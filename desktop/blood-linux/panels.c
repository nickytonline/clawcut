// Only native dialogs and font rendering run here. The Blood broker supplies
// a private JSON job and validates destinations before any project operation.
#include <gtk/gtk.h>
#include <json-c/json.h>
#include <math.h>

static const char *text(json_object *obj, const char *key, const char *fallback) {
    json_object *v = json_object_object_get(obj, key);
    return json_object_is_type(v, json_type_string) ? json_object_get_string(v) : fallback;
}

static int number(json_object *obj, const char *key, int fallback) {
    json_object *v = json_object_object_get(obj, key);
    return json_object_is_type(v, json_type_int) ? json_object_get_int(v) : fallback;
}

static void color(cairo_t *cr, const char *value, const char *fallback) {
    GdkRGBA rgba;
    if (!gdk_rgba_parse(&rgba, value)) gdk_rgba_parse(&rgba, fallback);
    cairo_set_source_rgb(cr, rgba.red, rgba.green, rgba.blue);
}

static PangoLayout *label(cairo_t *cr, json_object *style, const char *value,
                          int width, int size, gboolean sub) {
    PangoLayout *layout = pango_cairo_create_layout(cr);
    PangoFontDescription *font = pango_font_description_new();
    const char *family = text(style, "family", "System");
    const char *weight = sub ? "Regular" : text(style, "weight", "Bold");
    pango_font_description_set_family(font, !strcmp(family, "System") ? "Sans" : family);
    pango_font_description_set_weight(font, !strcmp(weight, "Bold") ? PANGO_WEIGHT_BOLD :
        !strcmp(weight, "Semibold") ? PANGO_WEIGHT_SEMIBOLD : PANGO_WEIGHT_NORMAL);
    if (json_object_get_boolean(json_object_object_get(style, "italic")))
        pango_font_description_set_style(font, PANGO_STYLE_ITALIC);
    pango_font_description_set_absolute_size(font, size * PANGO_SCALE);
    pango_layout_set_font_description(layout, font);
    pango_font_description_free(font);
    pango_layout_set_width(layout, width * PANGO_SCALE);
    pango_layout_set_wrap(layout, PANGO_WRAP_WORD_CHAR);
    pango_layout_set_alignment(layout, PANGO_ALIGN_CENTER);
    pango_layout_set_spacing(layout, round(size * .16) * PANGO_SCALE);
    pango_layout_set_text(layout, value, -1);
    return layout;
}

static int card(json_object *job) {
    int w = number(job, "width", 0), h = number(job, "height", 0);
    if (MIN(w,h) < 1 || MAX(w,h) > 3840) return 2;
    json_object *clip = json_object_object_get(job, "clip");
    json_object *style = json_object_object_get(clip, "cardStyle");
    const char *title = text(clip, "card", ""), *subtitle = text(clip, "subtitle", "");
    if (!*title || strlen(title) > 4096 || strlen(subtitle) > 4096) return 2;
    cairo_surface_t *surface = cairo_image_surface_create(CAIRO_FORMAT_RGB24, w, h);
    cairo_t *cr = cairo_create(surface);
    color(cr, text(style, "background", ""), "#151824");
    cairo_paint(cr);
    double scale = MIN(w,h)/1080.0, width = w/scale, height = h/scale;
    cairo_scale(cr, scale, scale);
    int initial = CLAMP(number(style, "size", 78), 1, 512);
    int small = CLAMP(number(style, "subtitleSize", 42), 1, 512);
    for (int size = initial;;) {
        PangoLayout *a = label(cr, style, title, width*.8, size, FALSE);
        PangoLayout *b = label(cr, style, subtitle, width*.8, MAX(1, small*size/initial), TRUE);
        int top, bottom = 0, gap = *subtitle ? round(size*.54) : 0;
        pango_layout_get_pixel_size(a, NULL, &top);
        if (*subtitle) pango_layout_get_pixel_size(b, NULL, &bottom);
        int total = top + gap + bottom;
        gboolean fits = total <= height*.84 || size == 1;
        if (fits) {
            double y = floor((height-total)/2);
            color(cr, text(style, "color", ""), "white");
            cairo_move_to(cr, width*.1, y);
            pango_cairo_show_layout(cr, a);
            color(cr, text(style, "subtitleColor", ""), "white");
            cairo_move_to(cr, width*.1, y+top+gap);
            pango_cairo_show_layout(cr, b);
        }
        g_object_unref(a);
        g_object_unref(b);
        if (fits) break;
        size = MAX(1, MIN(size-1, floor(size*height*.84/total)));
    }
    cairo_destroy(cr);
    cairo_status_t status = cairo_surface_write_to_png(surface, text(job, "path", ""));
    cairo_surface_destroy(surface);
    return status == CAIRO_STATUS_SUCCESS ? 0 : 1;
}

static gboolean reveal_movie(const char *path) {
    if (!g_path_is_absolute(path) || !g_file_test(path, G_FILE_TEST_IS_REGULAR)) return FALSE;
    GFile *file = g_file_new_for_path(path);
    char *uri = g_file_get_uri(file);
    GDBusConnection *bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    const char *uris[] = {uri, NULL};
    GVariant *result = bus ? g_dbus_connection_call_sync(bus, "org.freedesktop.FileManager1",
        "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1", "ShowItems",
        g_variant_new("(^ass)", uris, ""), G_VARIANT_TYPE_UNIT, G_DBUS_CALL_FLAGS_NONE,
        3000, NULL, NULL) : NULL;
    gboolean ok = result != NULL;
    if (result) g_variant_unref(result);
    else {
        // Desktops without FileManager1 can still open the containing folder.
        GFile *parent = g_file_get_parent(file);
        if (parent) {
            char *folder = g_file_get_uri(parent);
            ok = g_app_info_launch_default_for_uri(folder, NULL, NULL);
            g_free(folder);
            g_object_unref(parent);
        }
    }
    g_clear_object(&bus);
    g_free(uri);
    g_object_unref(file);
    return ok;
}

static int run(json_object *job) {
    const char *op = text(job, "op", ""), *message = text(job, "message", "");
    if (!strcmp(op, "card")) return card(job);
    if (!gtk_init_check(NULL, NULL)) return 1;
    char *answer = NULL;
    if (!strcmp(op, "revealMovie")) {
        if (reveal_movie(message)) answer = g_strdup("yes");
    } else if (!strcmp(op, "trashSkill")) {
        GFile *folder = g_file_new_for_path(message);
        if (g_file_trash(folder, NULL, NULL)) answer = g_strdup("yes");
        g_object_unref(folder);
    } else if (!strcmp(op, "skill")) {
        GtkWidget *dialog = gtk_file_chooser_dialog_new("Choose a Markdown file or open a skill folder",
            NULL, GTK_FILE_CHOOSER_ACTION_OPEN, "Cancel", GTK_RESPONSE_CANCEL,
            "Use current folder", GTK_RESPONSE_APPLY, "Open", GTK_RESPONSE_ACCEPT, NULL);
        GtkFileChooser *chooser = GTK_FILE_CHOOSER(dialog);
        gtk_file_chooser_set_create_folders(chooser, FALSE);
        int response = gtk_dialog_run(GTK_DIALOG(dialog));
        if (response == GTK_RESPONSE_ACCEPT) answer = gtk_file_chooser_get_filename(chooser);
        if (response == GTK_RESPONSE_APPLY) answer = gtk_file_chooser_get_current_folder(chooser);
        gtk_widget_destroy(dialog);
    } else if (!strcmp(op, "confirm")) {
        GtkWidget *alert = gtk_message_dialog_new(NULL, GTK_DIALOG_MODAL, GTK_MESSAGE_QUESTION,
            GTK_BUTTONS_NONE, "%s", message);
        gtk_dialog_add_buttons(GTK_DIALOG(alert), "Cancel", GTK_RESPONSE_CANCEL, "Continue", GTK_RESPONSE_ACCEPT, NULL);
        gtk_dialog_set_default_response(GTK_DIALOG(alert), GTK_RESPONSE_CANCEL);
        if (gtk_dialog_run(GTK_DIALOG(alert)) == GTK_RESPONSE_ACCEPT) answer = g_strdup("yes");
        gtk_widget_destroy(alert);
    } else {
        gboolean transcript = !strcmp(op, "transcript");
        gboolean save = !strcmp(op, "save"), file = !strcmp(op, "file") || transcript, create = !strcmp(op, "new");
        gboolean projects = !strcmp(op, "projects"), library = !strcmp(op, "library");
        gboolean logs = !strcmp(op, "logs");
        if (!save && !file && !create && !projects && !library && !logs && strcmp(op, "folder")) return 2;
        GtkFileChooserNative *panel = gtk_file_chooser_native_new(transcript ? "Load timestamped text" :
            save ? "Export video" : file ? "Add media" :
            logs ? "Choose a folder for the log export" :
            library ? "Choose an empty folder or a Clawcut global assets library" :
            projects ? "Choose the Clawcut projects folder" : create ? "Choose an empty project folder" : "Open project folder", NULL,
            save ? GTK_FILE_CHOOSER_ACTION_SAVE : file ? GTK_FILE_CHOOSER_ACTION_OPEN : GTK_FILE_CHOOSER_ACTION_SELECT_FOLDER,
            save ? "Save" : logs ? "Choose folder" : "Open", "Cancel");
        gtk_file_chooser_set_create_folders(GTK_FILE_CHOOSER(panel), create || save || projects || library || logs);
        if (transcript) {
            GtkFileFilter *filter = gtk_file_filter_new();
            gtk_file_filter_set_name(filter, "Text files");
            gtk_file_filter_add_pattern(filter, "*.[tT][xX][tT]");
            gtk_file_filter_add_mime_type(filter, "text/plain");
            gtk_file_chooser_add_filter(GTK_FILE_CHOOSER(panel), filter);
        }
        if (!save && !file && *message)
            gtk_file_chooser_set_current_folder(GTK_FILE_CHOOSER(panel), message);
        if (save) gtk_file_chooser_set_current_name(GTK_FILE_CHOOSER(panel), message);
        if (gtk_native_dialog_run(GTK_NATIVE_DIALOG(panel)) == GTK_RESPONSE_ACCEPT)
            answer = gtk_file_chooser_get_filename(GTK_FILE_CHOOSER(panel));
        g_object_unref(panel);
    }
    json_object *output = json_object_new_string(answer ? answer : "");
    puts(json_object_to_json_string(output));
    json_object_put(output);
    g_free(answer);
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    FILE *file = fopen(argv[1], "rb");
    if (!file) return 2;
    char *input = g_malloc(1048577);
    size_t n = fread(input, 1, 1048577, file);
    gboolean valid = n <= 1048576 && !ferror(file);
    fclose(file);
    input[MIN(n, 1048576)] = 0;
    json_object *job = valid ? json_tokener_parse(input) : NULL;
    g_free(input);
    int result = json_object_is_type(job, json_type_object) ? run(job) : 2;
    json_object_put(job);
    return result;
}
