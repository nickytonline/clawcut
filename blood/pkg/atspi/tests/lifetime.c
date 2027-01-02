#include "../bridge.c"
#include <assert.h>

int main(void) {
    const char text[] = "Searchprivé!Next";
    Node nodes[] = {
        { .id=1, .x=12, .y=4 },
        { .id=UINT64_C(0xa300000000000002), .parent=1, .role=8, .x=26, .y=10,
          .label_len=6, .value_at=6, .value_len=7 },
        { .id=3, .parent=1, .role=7, .label_at=13, .label_len=4 },
    };
    for (int cycle = 0; cycle < 25; cycle++) {
        assert(atspi_v1_open("Demo", 4) == 1);
        assert(atspi_v1_open("Other", 5) == 0);
        assert(!strcmp(atk_object_get_name(ATK_OBJECT(root)), "Demo"));
        atspi_v1_update(nodes, 3, text, sizeof(text)-1, nodes[1].id, 1, 6, 4);
        assert(child_count(ATK_OBJECT(root)) == 1);
        Control *button = g_object_ref(lookup(3));
        Control *field = g_object_ref(lookup(nodes[1].id));
        assert(!strcmp(field->text, "privé!"));
        assert(atk_text_get_caret_offset(ATK_TEXT(field)) == 5);
        gint from, to;
        gchar *selected = atk_text_get_selection(ATK_TEXT(field), 0, &from, &to);
        assert(from == 4 && to == 5 && !strcmp(selected, "é"));
        g_free(selected);
        assert(atk_component_grab_focus(ATK_COMPONENT(field)));
        assert(!atk_action_do_action(ATK_ACTION(button),0));
        assert(atspi_v1_action(Focus) == nodes[1].id);
        assert(!atk_action_do_action(ATK_ACTION(button),-1));
        assert(!atk_action_do_action(ATK_ACTION(button),20));
        assert(!atspi_v1_action(Press));
        assert(atk_action_do_action(ATK_ACTION(button),0));
        assert(atspi_v1_action(Press)==3);
        assert(atk_action_do_action(ATK_ACTION(button),0));
        nodes[2].flags = Disabled;
        atspi_v1_update(nodes, 3, text, sizeof(text)-1, 0, 1, 0, 0);
        assert(!atspi_v1_action(Press));
        assert(!atk_action_do_action(ATK_ACTION(button),0));
        assert(!atk_component_grab_focus(ATK_COMPONENT(button)));
        nodes[2].flags = 0;
        atspi_v1_update(nodes, 3, text, sizeof(text)-1, 0, 0, 0, 0);
        assert(!atk_action_do_action(ATK_ACTION(button),0));
        assert(!atk_component_grab_focus(ATK_COMPONENT(field)));
        assert(atk_action_get_n_actions(ATK_ACTION(button)) == 0);
        assert(!atspi_v1_action(Press));
        assert(!atspi_v1_action(Focus));
        atspi_v1_update(nodes, 3, text, sizeof(text)-1, 0, 1, 0, 0);
        assert(atk_action_do_action(ATK_ACTION(button),0));
        atspi_v1_close();
        assert(!atspi_v1_action(Press));
        assert(!atk_action_do_action(ATK_ACTION(button),0));
        assert(child_count(ATK_OBJECT(root)) == 0);
        assert(!*field->text && !atk_object_get_name(ATK_OBJECT(field)));
        assert(atspi_v1_open("Other", 5));
        atspi_v1_update(nodes, 3, text, sizeof(text)-1, 0, 1, 0, 0);
        assert(!atk_action_do_action(ATK_ACTION(button),0));
        assert(!atk_component_grab_focus(ATK_COMPONENT(field)));
        assert(!atspi_v1_action(Press));
        assert(atk_action_do_action(ATK_ACTION(lookup(3)),0));
        assert(atspi_v1_action(Press) == 3);
        atspi_v1_close();
        g_object_unref(button);
        g_object_unref(field);
    }
    return 0;
}
