// Publish Blood's committed semantic tree through the desktop AT-SPI bridge.
// Only the UI thread runs the bridge and handles its actions.
#include <stdint.h>
#include <stddef.h>

// ui.engine.A11yNode, Blood 0.0.30. Offsets in this ABI are UTF-8 bytes.
typedef struct {
    uint64_t id, parent;
    float x, y, w, h;
    uint32_t label_at, label_len, value_at, value_len, position, size;
    uint8_t role, flags;
    uint16_t reserved;
    uint32_t pad;
} Node;
_Static_assert(sizeof(Node) == 64 && offsetof(Node, role) == 56, "Blood accessibility ABI");

#include <atk/atk.h>
#include <atk-bridge.h>
#include <string.h>

enum { Checked = 1, Selected = 4, Disabled = 8, Selectable = 16, ReadOnly = 32 };
static AtkRole role(const Node *n) {
    static const AtkRole map[] = {
        ATK_ROLE_PANEL, ATK_ROLE_TABLE, ATK_ROLE_SCROLL_PANE, ATK_ROLE_LIST,
        ATK_ROLE_LIST_ITEM, ATK_ROLE_HEADING, ATK_ROLE_LABEL, ATK_ROLE_PUSH_BUTTON,
        ATK_ROLE_ENTRY, ATK_ROLE_CHECK_BOX, ATK_ROLE_DIALOG, ATK_ROLE_EMBEDDED,
        ATK_ROLE_RADIO_BUTTON, ATK_ROLE_IMAGE
    };
    if (!n->parent && !n->role) return ATK_ROLE_FRAME;
    return n->role < G_N_ELEMENTS(map) ? map[n->role] : ATK_ROLE_UNKNOWN;
}

typedef struct {
    AtkObject base;
    Node node;
    GPtrArray *children;
    gchar *text;
    gint caret, anchor;
    gint64 retired_at;
    guint placed;
    gboolean alive, focused, active, seen;
} Control;
typedef AtkObjectClass ControlClass;
typedef Control BloodControl, BloodButton, BloodField, BloodFrame;
typedef ControlClass BloodControlClass, BloodButtonClass, BloodFieldClass, BloodFrameClass;
static void component_init(AtkComponentIface *);
static void action_init(AtkActionIface *);
static void text_init(AtkTextIface *);
G_DEFINE_TYPE_WITH_CODE(BloodControl, control, ATK_TYPE_OBJECT,
                        G_IMPLEMENT_INTERFACE(ATK_TYPE_COMPONENT, component_init))
G_DEFINE_TYPE_WITH_CODE(BloodButton, button, control_get_type(),
                        G_IMPLEMENT_INTERFACE(ATK_TYPE_ACTION, action_init))
G_DEFINE_TYPE_WITH_CODE(BloodField, field, control_get_type(),
                        G_IMPLEMENT_INTERFACE(ATK_TYPE_TEXT, text_init))
G_DEFINE_TYPE_WITH_CODE(BloodFrame, frame, control_get_type(),
                        G_IMPLEMENT_INTERFACE(ATK_TYPE_WINDOW, NULL))
static void button_init(BloodButton *b) { (void)b; }
static void button_class_init(BloodButtonClass *b) { (void)b; }
static void field_init(BloodField *f) { (void)f; }
static void field_class_init(BloodFieldClass *f) { (void)f; }
static void frame_init(BloodFrame *f) { (void)f; }
static void frame_class_init(BloodFrameClass *f) { (void)f; }

static Control *root;
static GHashTable *controls;
static GQueue retired = G_QUEUE_INIT;
enum { Press, Focus, Activity, EventCount };
static uint64_t pending[EventCount];
static gboolean active;
static AtkObject *get_root(void) { return ATK_OBJECT(root); }
static const gchar *toolkit(void) { return "Blood"; }
static const gchar *version(void) { return "0.0.30"; }
static Control *lookup(uint64_t id) { return id ? g_hash_table_lookup(controls, &id) : root; }
static gint child_count(AtkObject *a) { return (gint)((Control *)a)->children->len; }
static AtkObject *child(AtkObject *a, gint i) {
    if (i < 0 || i >= child_count(a)) return NULL;
    return g_object_ref(g_ptr_array_index(((Control *)a)->children, i));
}
static gint position(AtkObject *a) {
    Control *p = (Control *)atk_object_get_parent(a);
    guint at;
    return p && g_ptr_array_find(p->children, a, &at) ? (gint)at : -1;
}
static gboolean focusable(Control *c) { return ATK_IS_ACTION(c) || ATK_IS_TEXT(c); }
static AtkStateSet *states(AtkObject *a) {
    Control *c = (Control *)a;
    AtkStateSet *set = atk_state_set_new();
    if (!c->alive) {
        atk_state_set_add_state(set, ATK_STATE_DEFUNCT);
        return set;
    }
    atk_state_set_add_state(set, ATK_STATE_VISIBLE);
    atk_state_set_add_state(set, ATK_STATE_SHOWING);
    if (!(c->node.flags & Disabled)) {
        atk_state_set_add_state(set, ATK_STATE_ENABLED);
        atk_state_set_add_state(set, ATK_STATE_SENSITIVE);
        if (focusable(c)) atk_state_set_add_state(set, ATK_STATE_FOCUSABLE);
    }
    if (c->active) atk_state_set_add_state(set, ATK_STATE_ACTIVE);
    if (c->focused) atk_state_set_add_state(set, ATK_STATE_FOCUSED);
    if (c->node.flags & Checked) atk_state_set_add_state(set, ATK_STATE_CHECKED);
    if (c->node.flags & Selectable) atk_state_set_add_state(set, ATK_STATE_SELECTABLE);
    if (c->node.flags & Selected) atk_state_set_add_state(set, ATK_STATE_SELECTED);
    if (ATK_IS_TEXT(c) && !(c->node.flags & (ReadOnly | Disabled))) atk_state_set_add_state(set, ATK_STATE_EDITABLE);
    return set;
}
static void control_finalize(GObject *object) {
    Control *c = (Control *)object;
    g_ptr_array_unref(c->children);
    g_free(c->text);
    G_OBJECT_CLASS(control_parent_class)->finalize(object);
}
static void control_init(Control *c) {
    c->alive = TRUE;
    c->children = g_ptr_array_new();
    c->text = g_strdup("");
}
static void control_class_init(ControlClass *klass) {
    G_OBJECT_CLASS(klass)->finalize = control_finalize;
    klass->get_n_children = child_count;
    klass->ref_child = child;
    klass->get_index_in_parent = position;
    klass->ref_state_set = states;
}
static void extents(AtkComponent *obj, gint *x, gint *y, gint *w, gint *h, AtkCoordType coords) {
    Control *c = (Control *)obj;
    *x = c->node.x;
    *y = c->node.y;
    *w = c->node.w;
    *h = c->node.h;
    if (coords != ATK_XY_PARENT) {
        while ((c = (Control *)atk_object_get_parent(ATK_OBJECT(c)))) {
            *x += c->node.x;
            *y += c->node.y;
        }
    }
}
static gboolean queue(Control *c, int focus) {
    if (!active || !c->alive || !focusable(c) || (c->node.flags & Disabled) ||
        pending[Press] || pending[Focus]) return FALSE;
    pending[focus] = c->node.id;
    return TRUE;
}
static gboolean grab(AtkComponent *obj) { return queue((Control *)obj, Focus); }
static void component_init(AtkComponentIface *iface) {
    iface->get_extents = extents;
    iface->grab_focus = grab;
}
static gint actions(AtkAction *a) {
    Control *c = (Control *)a;
    return active && c->alive && !(c->node.flags & Disabled);
}
static gboolean press(AtkAction *a, gint i) { return i == 0 && queue((Control *)a, Press); }
static const gchar *action_name(AtkAction *a, gint i) { return i == 0 && actions(a) ? "click" : NULL; }
static void action_init(AtkActionIface *iface) {
    iface->get_n_actions = actions;
    iface->do_action = press;
    iface->get_name = action_name;
}
static gint length(AtkText *a) { return g_utf8_strlen(((Control *)a)->text, -1); }
static gint caret(AtkText *a) { return ((Control *)a)->caret; }
static gchar *substring(AtkText *a, gint from, gint to) {
    gint count = length(a);
    from = CLAMP(from, 0, count);
    to = to == -1 ? count : CLAMP(to, from, count);
    return g_utf8_substring(((Control *)a)->text, from, to);
}
static gunichar character(AtkText *a, gint at) {
    if (at < 0 || at >= length(a)) return 0;
    return g_utf8_get_char(g_utf8_offset_to_pointer(((Control *)a)->text, at));
}
static gint selections(AtkText *a) { return caret(a) != ((Control *)a)->anchor; }
static gchar *selection(AtkText *a, gint index, gint *from, gint *to) {
    Control *c = (Control *)a;
    if (index || !selections(a)) { *from = *to = -1; return NULL; }
    *from = MIN(c->anchor, c->caret);
    *to = MAX(c->anchor, c->caret);
    return substring(a, *from, *to);
}
static void text_init(AtkTextIface *iface) {
    iface->get_text = substring;
    iface->get_character_count = length;
    iface->get_character_at_offset = character;
    iface->get_caret_offset = caret;
    iface->get_n_selections = selections;
    iface->get_selection = selection;
}
static void update_text(Control *c, gchar *value, uint32_t cursor, uint32_t anchor) {
    if (strcmp(c->text, value)) {
        const gchar *old = c->text, *next = value;
        gint prefix = 0;
        while (*old && *next && g_utf8_get_char(old) == g_utf8_get_char(next)) {
            old = g_utf8_next_char(old);
            next = g_utf8_next_char(next);
            prefix++;
        }
        const gchar *end = old + strlen(old), *last = next + strlen(next);
        while (end > old && last > next && g_utf8_get_char(g_utf8_prev_char(end)) == g_utf8_get_char(g_utf8_prev_char(last))) {
            end = g_utf8_prev_char(end);
            last = g_utf8_prev_char(last);
        }
        if (end > old) g_signal_emit_by_name(c, "text-changed::delete", prefix, (gint)g_utf8_strlen(old, end-old));
        g_free(c->text);
        c->text = value;
        if (last > next) g_signal_emit_by_name(c, "text-changed::insert", prefix, (gint)g_utf8_strlen(next, last-next));
    } else g_free(value);
    gint head = g_utf8_strlen(c->text, MIN(cursor, strlen(c->text)));
    gint start = g_utf8_strlen(c->text, MIN(anchor, strlen(c->text)));
    gboolean moved = c->caret != head;
    gboolean changed = (head != start || c->caret != c->anchor) && (moved || start != c->anchor);
    c->caret = head;
    c->anchor = start;
    if (moved) g_signal_emit_by_name(c, "text-caret-moved", head);
    if (changed) g_signal_emit_by_name(c, "text-selection-changed");
}

int32_t atspi_v1_open(const char *name, uint64_t size) {
    if (controls || !size || !g_utf8_validate(name, size, NULL) ||
        g_getenv("NO_AT_BRIDGE") || !g_getenv("DBUS_SESSION_BUS_ADDRESS")) return 0;
    gchar *title = g_strndup(name, size);
    if (!root) {
        // ATK has one process-wide toolkit. Never replace a live GTK root.
        if (atk_get_root()) { g_free(title); return 0; }
        root = g_object_new(control_get_type(), NULL);
        atk_object_set_name(ATK_OBJECT(root), title);
        atk_object_set_role(ATK_OBJECT(root), ATK_ROLE_APPLICATION);
        AtkUtilClass *util = g_type_class_ref(ATK_TYPE_UTIL);
        util->get_root = get_root;
        util->get_toolkit_name = toolkit;
        util->get_toolkit_version = version;
        if (atk_bridge_adaptor_init(NULL, NULL) != 0) {
            g_clear_object(&root);
            g_free(title);
            return 0;
        }
    } else atk_object_set_name(ATK_OBJECT(root), title);
    g_free(title);
    controls = g_hash_table_new_full(g_int64_hash, g_int64_equal, NULL, g_object_unref);
    return 1;
}
static void detach(Control *c) {
    Control *p = (Control *)atk_object_get_parent(ATK_OBJECT(c));
    gint pos = position(ATK_OBJECT(c));
    if (p && pos >= 0) {
        g_ptr_array_remove_index(p->children, pos);
        if (p == root || p->seen)
            g_signal_emit_by_name(p, "children-changed::remove", pos, c, NULL);
        atk_object_set_parent(ATK_OBJECT(c), NULL);
    }
}
// A screen reader may query the source of a queued removal. Hold a
// bounded set of inert objects briefly, with private values erased.
static void release_retired(gboolean all) {
    gint64 cutoff = g_get_monotonic_time() - G_USEC_PER_SEC;
    Control *c;
    while ((c = g_queue_peek_head(&retired)) && (all || retired.length > 512 || c->retired_at < cutoff))
        g_object_unref(g_queue_pop_head(&retired));
}
static gboolean discard(gpointer key, gpointer obj, gpointer data) {
    (void)key;
    Control *c = obj;
    if (data && c->seen) return FALSE;
    c->alive = FALSE;
    detach(c);
    if (data) {
        c->retired_at = g_get_monotonic_time();
        g_queue_push_tail(&retired, g_object_ref(c));
    }
    // Clients and the bridge may retain an object across a scene switch.
    g_free(c->text);
    c->text = g_strdup("");
    c->caret = c->anchor = 0;
    g_clear_pointer(&ATK_OBJECT(c)->name, g_free);
    atk_object_notify_state_change(ATK_OBJECT(c), ATK_STATE_DEFUNCT, TRUE);
    return TRUE;
}
void atspi_v1_close(void) {
    active = FALSE;
    memset(pending, 0, sizeof pending);
    if (controls) g_hash_table_foreach_remove(controls, discard, NULL);
    g_clear_pointer(&controls, g_hash_table_unref);
    release_retired(TRUE);
}
static Control *create(AtkRole kind, const Node *node) {
    GType type = control_get_type();
    if (kind == ATK_ROLE_FRAME) type = frame_get_type();
    if (kind == ATK_ROLE_ENTRY) type = field_get_type();
    if (kind == ATK_ROLE_PUSH_BUTTON || kind == ATK_ROLE_CHECK_BOX || kind == ATK_ROLE_RADIO_BUTTON)
        type = button_get_type();
    Control *c = g_object_new(type, NULL);
    c->node = *node;
    atk_object_set_role(ATK_OBJECT(c), kind);
    g_hash_table_insert(controls, &c->node.id, c);
    return c;
}
static gchar *slice(const char *bytes, uint64_t size, uint32_t at, uint32_t len) {
    if (!len || at > size || len > size-at) return g_strdup("");
    return g_utf8_make_valid(bytes+at, len);
}
void atspi_v1_update(const Node *nodes, uint64_t count, const char *bytes, uint64_t size,
                     uint64_t focus, uint32_t window_active, uint32_t head, uint32_t anchor) {
    if (!controls) return;
    pending[Press] = pending[Focus] = 0;
    active = window_active;
    root->placed = 0;
    // Retire missing controls before assigning positions. A filtered-out
    // sibling must not make every later row look as if it moved.
    for (uint64_t i = 0; i < count; i++) {
        Control *c = lookup(nodes[i].id);
        if (c && atk_object_get_role(ATK_OBJECT(c)) == role(nodes+i)) c->seen = TRUE;
    }
    g_hash_table_foreach_remove(controls, discard, root);
    for (uint64_t i = 0; i < count; i++) {
        const Node *n = nodes+i;
        AtkRole kind = role(n);
        Control *c = lookup(n->id);
        if (!c) c = create(kind, n);
        AtkObject *a = ATK_OBJECT(c);
        c->seen = FALSE;
        c->placed = 0;
        Node old = c->node;
        c->node = *n;
        gchar *name = slice(bytes, size, n->label_at, n->label_len);
        if (kind == ATK_ROLE_FRAME && !*name) {
            g_free(name);
            name = g_strdup(atk_object_get_name(ATK_OBJECT(root)));
        }
        if (g_strcmp0(name, atk_object_get_name(a))) atk_object_set_name(a, name);
        g_free(name);
        Control *p = lookup(n->parent);
        if (p) {
            guint at = p->placed++;
            if (at >= p->children->len || g_ptr_array_index(p->children, at) != c) {
                detach(c);
                atk_object_set_parent(a, ATK_OBJECT(p));
                g_ptr_array_insert(p->children, at, c);
                g_signal_emit_by_name(p, "children-changed::add", at, c, NULL);
            }
        }
        if ((n->flags ^ old.flags) & Disabled) {
            atk_object_notify_state_change(a, ATK_STATE_ENABLED, !(n->flags & Disabled));
            atk_object_notify_state_change(a, ATK_STATE_SENSITIVE, !(n->flags & Disabled));
            if (focusable(c)) atk_object_notify_state_change(a, ATK_STATE_FOCUSABLE, !(n->flags & Disabled));
        }
        if (kind == ATK_ROLE_ENTRY && ((n->flags ^ old.flags) & (ReadOnly | Disabled)))
            atk_object_notify_state_change(a, ATK_STATE_EDITABLE, !(n->flags & (ReadOnly | Disabled)));
        if ((n->flags ^ old.flags) & Checked)
            atk_object_notify_state_change(a, ATK_STATE_CHECKED, !!(n->flags & Checked));
        if ((n->flags ^ old.flags) & Selected)
            atk_object_notify_state_change(a, ATK_STATE_SELECTED, !!(n->flags & Selected));
        if (kind == ATK_ROLE_FRAME && c->active != active) {
            c->active = active;
            atk_object_notify_state_change(a, ATK_STATE_ACTIVE, active);
            g_signal_emit_by_name(c, active ? "activate" : "deactivate");
        }
        gboolean focused = active && n->id == focus;
        if (c->focused != focused) {
            c->focused = focused;
            atk_object_notify_state_change(a, ATK_STATE_FOCUSED, focused);
        }
        if (kind == ATK_ROLE_ENTRY)
            update_text(c, slice(bytes, size, n->value_at, n->value_len), focused ? head : 0, focused ? anchor : 0);
    }
}
uint64_t atspi_v1_action(uint32_t focus) {
    if (!controls || focus >= EventCount) return 0;
    if (focus == Press) {
        release_retired(FALSE);
        for (int i = 0; i < 16 && !pending[Press] && !pending[Focus]; ++i) {
            if (!g_main_context_iteration(NULL, FALSE)) break;
            pending[Activity] = 1;
        }
    }
    uint64_t id = pending[focus];
    pending[focus] = 0;
    return id;
}
