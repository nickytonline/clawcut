// A short-lived system dialog and GDI+ helper, like the AppKit helper on macOS.
// No project lookup or permission decisions live in this process.
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.Serialization.Json;
using System.Windows.Forms;
using Microsoft.VisualBasic.FileIO;

public sealed class Style {
    public string family, weight, background, color, subtitleColor;
    public int size, subtitleSize;
    public bool italic;
}
public sealed class Clip { public string card, subtitle; public Style cardStyle; }
public sealed class Job {
    public string op, path, message;
    public int width, height;
    public Clip clip;
}

static class Panels {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int SHParseDisplayName(string path, IntPtr context, out IntPtr item, uint flags, IntPtr attributes);
    [DllImport("shell32.dll", ExactSpelling = true)]
    static extern int SHOpenFolderAndSelectItems(IntPtr item, uint count, IntPtr children, uint flags);

    static bool RevealMovie(string path) {
        if (!File.Exists(path)) return false;
        IntPtr item;
        if (SHParseDisplayName(path, IntPtr.Zero, out item, 0, IntPtr.Zero) != 0) return false;
        try {
            return SHOpenFolderAndSelectItems(item, 0, IntPtr.Zero, 0) == 0;
        } finally {
            Marshal.FreeCoTaskMem(item);
        }
    }

    static Color Ink(string hex, Color fallback) {
        int value;
        if (hex == null || hex.Length != 7 || hex[0] != '#' ||
            !Int32.TryParse(hex.Substring(1), System.Globalization.NumberStyles.HexNumber,
                System.Globalization.CultureInfo.InvariantCulture, out value)) return fallback;
        return Color.FromArgb(255, Color.FromArgb(value));
    }

    static Font Face(Style style, float size, bool sub) {
        string family = String.IsNullOrEmpty(style.family) || style.family == "System" ? "Segoe UI" : style.family;
        FontStyle traits = style.italic ? FontStyle.Italic : FontStyle.Regular;
        if (!sub && style.weight != "Regular") traits |= FontStyle.Bold;
        return new Font(family, size, traits, GraphicsUnit.Pixel);
    }

    static int Card(Job job) {
        int w = job.width, h = job.height;
        if (Math.Min(w,h) < 1 || Math.Max(w,h) > 3840 || job.clip == null) return 2;
        string title = job.clip.card, sub = job.clip.subtitle ?? "";
        if (String.IsNullOrEmpty(title) || title.Length > 4096 || sub.Length > 4096) return 2;
        Style style = job.clip.cardStyle ?? new Style { size = 78, subtitleSize = 42, weight = "Bold" };
        float scale = Math.Min(w,h) / 1080f, width = w/scale, height = h/scale;
        int initial = Math.Max(1, Math.Min(style.size, 512)), small = Math.Max(1, Math.Min(style.subtitleSize, 512));
        using (var image = new Bitmap(w,h))
        using (var g = Graphics.FromImage(image))
        using (var format = new StringFormat { Alignment = StringAlignment.Center })
        using (var foreground = new SolidBrush(Ink(style.color, Color.White)))
        using (var secondary = new SolidBrush(Ink(style.subtitleColor, Color.White))) {
            g.Clear(Ink(style.background, Color.FromArgb(21,24,36)));
            g.TextRenderingHint = TextRenderingHint.AntiAlias;
            g.PageUnit = GraphicsUnit.Pixel;
            g.ScaleTransform(scale, scale);
            var bounds = new SizeF(width*.8f, 100000);
            for (int size = initial;;) {
                using (var a = Face(style, size, false))
                using (var b = Face(style, Math.Max(1, small*size/initial), true)) {
                    float top = g.MeasureString(title, a, bounds, format).Height;
                    float gap = sub.Length == 0 ? 0 : size*.54f;
                    float total = top + gap + g.MeasureString(sub, b, bounds, format).Height;
                    if (total <= height*.84f || size == 1) {
                        var area = new RectangleF(width*.1f, (height-total)/2, bounds.Width, height);
                        g.DrawString(title, a, foreground, area, format);
                        area.Y += top + gap;
                        g.DrawString(sub, b, secondary, area, format);
                        break;
                    }
                    size = Math.Max(1, Math.Min(size-1, (int)(size*height*.84f/total)));
                }
            }
            image.Save(job.path, ImageFormat.Png);
        }
        return 0;
    }

    [STAThread]
    static int Main(string[] args) {
        if (args.Length != 1) return 2;
        try {
            Job job;
            using (var input = File.OpenRead(args[0])) {
                if (input.Length > 1048576) return 2;
                job = (Job)new DataContractJsonSerializer(typeof(Job)).ReadObject(input);
            }
            if (job.op == "card") return Card(job);
            Application.EnableVisualStyles();
            string answer = "";
            switch (job.op) {
                case "revealMovie":
                    if (RevealMovie(job.message)) answer = "yes";
                    break;
                case "trashSkill":
                    FileSystem.DeleteDirectory(job.message, UIOption.OnlyErrorDialogs,
                        RecycleOption.SendToRecycleBin, UICancelOption.ThrowException);
                    answer = "yes";
                    break;
                case "skill":
                    const string currentFolder = "Use this skill folder";
                    using (var panel = new OpenFileDialog {
                        Title = "Choose Markdown or open a folder and use this skill folder",
                        Filter = "Markdown|*.md;*.markdown", FileName = currentFolder,
                        CheckFileExists = false, AddExtension = false, ValidateNames = false,
                        DereferenceLinks = false
                    }) {
                        if (panel.ShowDialog() == DialogResult.OK)
                            answer = Path.GetFileName(panel.FileName) == currentFolder
                                ? Path.GetDirectoryName(panel.FileName) : panel.FileName;
                    }
                    break;
                case "confirm":
                    if (MessageBox.Show(job.message, "Export video", MessageBoxButtons.YesNo,
                        MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes) answer = "yes";
                    break;
                case "transcript":
                    using (var panel = new OpenFileDialog { Title = "Load timestamped text",
                        DefaultExt = "txt", Filter = "Text files|*.txt" })
                        if (panel.ShowDialog() == DialogResult.OK) answer = panel.FileName;
                    break;
                case "file":
                    using (var panel = new OpenFileDialog { Title = "Add media" })
                        if (panel.ShowDialog() == DialogResult.OK) answer = panel.FileName;
                    break;
                case "save":
                    using (var panel = new SaveFileDialog { Title = "Export video", FileName = job.message,
                        DefaultExt = "mp4", Filter = "MP4 video|*.mp4", OverwritePrompt = false })
                        if (panel.ShowDialog() == DialogResult.OK) answer = panel.FileName;
                    break;
                case "new": case "folder": case "projects": case "library": case "logs":
                    using (var panel = new FolderBrowserDialog { ShowNewFolderButton = job.op != "folder",
                        SelectedPath = job.message ?? "",
                        Description = job.op == "logs" ? "Choose a folder for the log export" :
                            job.op == "library" ? "Choose an empty folder or a Clawcut global assets library" :
                            job.op == "projects" ? "Choose the Clawcut projects folder" :
                            job.op == "new" ? "Choose an empty project folder" : "Open project folder" })
                        if (panel.ShowDialog() == DialogResult.OK) answer = panel.SelectedPath;
                    break;
                default: return 2;
            }
            new DataContractJsonSerializer(typeof(string)).WriteObject(Console.OpenStandardOutput(), answer);
            return 0;
        } catch (Exception) { return 1; }
    }
}
