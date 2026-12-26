using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

internal static class NativeDialogs
{
    internal static int Active;
    internal static string ViewerTitle(int port) => $"Precision Picker R7 | {port}";

    // The scene command accepts only PLY, the mesh command only OBJ (also several tiles)
    internal static bool AcceptsMesh(string path) => Path.GetExtension(path).Equals(".obj", StringComparison.OrdinalIgnoreCase);
    internal static bool Accepts(string path, bool reference)
    {
        string extension = Path.GetExtension(path).ToLowerInvariant();
        if (reference) return extension == ".e57";
        string name = Path.GetFileName(path);
        return extension is ".ply" or ".sog" || name is "meta.json" or "lod-meta.json";
    }

    delegate bool EnumProc(nint handle, nint data);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, nint data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(nint handle);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(nint handle, StringBuilder text, int max);
    [DllImport("kernel32.dll")] static extern ushort SetThreadUILanguage(ushort language);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(nint handle);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint handle, out uint process);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint to, bool on);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(nint handle);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    sealed class Owner(nint handle) : IWin32Window { public nint Handle => handle; }

    // The dialog needs the app window as its owner: without an owner, and with the app in front, it opens behind it.
    // A search by title only fails when the page title is different, so the window is searched first
    // by the browser process started by the host,
    // then by title (the old one too), then the foreground window if it belongs to the app.
    internal const string AppTitle = "RayPick";  // window title of the app
    internal static int BrowserProcess;

    static string TitleOf(nint handle)
    {
        var title = new StringBuilder(512);
        GetWindowText(handle, title, title.Capacity);
        return title.ToString();
    }

    static bool IsAppTitle(string text, string legacy) =>
        text == AppTitle || text.StartsWith(AppTitle + " - ", StringComparison.Ordinal) ||
        text == legacy || text.StartsWith(legacy + " - ", StringComparison.Ordinal);

    static nint FindViewer(int port)
    {
        string legacy = ViewerTitle(port);
        nint byProcess = 0, byTitle = 0;
        EnumWindows((handle, _) => {
            if (!IsWindowVisible(handle)) return true;
            if (!IsAppTitle(TitleOf(handle), legacy)) return true;
            GetWindowThreadProcessId(handle, out uint process);
            if (BrowserProcess != 0 && process == BrowserProcess) { byProcess = handle; return false; }
            if (byTitle == 0) byTitle = handle;
            return true;
        }, 0);
        if (byProcess != 0) return byProcess;
        if (byTitle != 0) return byTitle;
        nint front = GetForegroundWindow();
        return front != 0 && IsAppTitle(TitleOf(front), legacy) ? front : 0;
    }

    // Brings the dialog window to the front even if the host is not the foreground process (the user has just clicked
    // in the app window): it attaches for a moment to the input of the foreground thread.
    static void Front(nint handle)
    {
        nint foreground = GetForegroundWindow();
        uint other = foreground == 0 ? 0 : GetWindowThreadProcessId(foreground, out _), me = GetCurrentThreadId();
        bool attached = other != 0 && other != me && AttachThreadInput(me, other, true);
        try { BringWindowToTop(handle); SetForegroundWindow(handle); }
        finally { if (attached) AttachThreadInput(me, other, false); }
    }

    // last folder for each file type ("gaussian", "reference"), in the app profile
    static string FoldersFile => Path.Combine(UserPaths.Root, "dialog-folders.json");
    static readonly object foldersLock = new();
    internal static string? LastFolder(string kind)
    {
        try {
            lock (foldersLock) {
                if (!File.Exists(FoldersFile)) return null;
                var map = System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(FoldersFile));
                return map != null && map.TryGetValue(kind, out var dir) && Directory.Exists(dir) ? dir : null;
            }
        } catch { return null; }
    }
    internal static void RememberFolder(string kind, string? dir, Action<string> log)
    {
        if (string.IsNullOrWhiteSpace(dir)) return;
        try {
            lock (foldersLock) {
                var map = File.Exists(FoldersFile)
                    ? System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(FoldersFile)) ?? new()
                    : new Dictionary<string, string>();
                map[kind] = dir;
                Directory.CreateDirectory(UserPaths.Root);
                File.WriteAllText(FoldersFile, System.Text.Json.JsonSerializer.Serialize(map, new System.Text.Json.JsonSerializerOptions { WriteIndented = true }));
            }
        } catch (Exception e) { log("Last folder not saved: " + e.Message); }
    }

    // after a scene is opened, the E57 and mesh dialogs start from the folder of its PLY
    internal static void RememberSceneFolder(string? dir, Action<string> log)
    {
        RememberFolder("reference", dir, log);
        RememberFolder("mesh", dir, log);
    }

    internal static Task<string?> Choose(string kind, int port, Action<string> log, string? initial = null)
    {
        if (Interlocked.CompareExchange(ref Active, 1, 0) != 0)
            throw new InvalidOperationException("A selection window is already open.");
        var done = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(() => {
            nint viewer = 0;
            try {
                var english = CultureInfo.GetCultureInfo("en-US");
                Thread.CurrentThread.CurrentUICulture = english;
                SetThreadUILanguage((ushort)english.LCID);
                viewer = FindViewer(port);
                using var owner = new Form {
                    Text = "File selection", ShowInTaskbar = false, TopMost = true, Opacity = 0,
                    Width = 1, Height = 1, StartPosition = FormStartPosition.CenterScreen
                };
                if (viewer == 0) owner.Show();
                else owner.Show(new Owner(viewer));
                owner.Activate();
                Front(owner.Handle);
                log($"Opening {kind} selection for viewer {viewer} on port {port}, owner {owner.Handle}");
                string? path;
                // folder of the recorded sessions (kind "folder"), in front of the app window like the others
                if (kind == "mesh") {
                    // One or more OBJ together (tiles of the same mesh); the paths, one per line. "All files" lets the user
                    // choose a PLY, which the service refuses with a message that says which command to use
                    using var dialog = new OpenFileDialog {
                        AutoUpgradeEnabled = true, RestoreDirectory = true, CheckFileExists = true, Multiselect = true,
                        InitialDirectory = LastFolder("mesh") ?? LastFolder("gaussian") ?? Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "demo")),
                        Title = "Open mesh (one OBJ, or all the tiles of the same mesh)",
                        Filter = "Wavefront OBJ meshes (*.obj)|*.obj|All files (*.*)|*.*"
                    };
                    path = dialog.ShowDialog(owner) == DialogResult.OK ? string.Join("\n", dialog.FileNames) : null;
                    if (path != null) RememberFolder("mesh", Path.GetDirectoryName(dialog.FileNames[0]), log);
                } else if (kind == "folder") {
                    using var dialog = new FolderBrowserDialog {
                        Description = "Choose the folder for the recorded sessions", UseDescriptionForTitle = true,
                        ShowNewFolderButton = true
                    };
                    if (!string.IsNullOrWhiteSpace(initial)) {
                        string start = initial;
                        while (!Directory.Exists(start) && Path.GetDirectoryName(start) is string up && up != start) start = up;
                        if (Directory.Exists(start)) { dialog.InitialDirectory = start; dialog.SelectedPath = start; }
                    }
                    path = dialog.ShowDialog(owner) == DialogResult.OK ? dialog.SelectedPath : null;
                } else {
                    bool reference = kind == "reference";
                    // the dialog starts from the last folder used for that file type (one for PLY, one for E57), remembered on this
                    // PC in dialog-folders.json of the profile; if it no longer exists, demo
                    using var dialog = new OpenFileDialog {
                        AutoUpgradeEnabled = true, RestoreDirectory = true, CheckFileExists = true,
                        InitialDirectory = LastFolder(kind) ?? Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "demo")),
                        Title = reference ? "Open E57 reference cloud" : "Open Gaussian Splatting (.ply)",
                        Filter = reference ? "E57 reference clouds (*.e57)|*.e57" :
                            "Gaussian Splatting models (*.ply)|*.ply"
                    };
                    path = dialog.ShowDialog(owner) == DialogResult.OK ? dialog.FileName : null;
                    if (path != null && (!Accepts(path, reference) || !reference && !path.EndsWith(".ply", StringComparison.OrdinalIgnoreCase)))
                        throw new InvalidDataException(reference ? "Choose an E57 reference cloud." : "Choose a Gaussian Splatting model in PLY format.");
                    if (path != null) RememberFolder(kind, Path.GetDirectoryName(path), log);
                    // after a PLY, the E57 dialog (and the others) starts from its folder;
                    // if an E57 is then chosen elsewhere, that folder is remembered (one folder per type, also after a restart)
                    if (path != null && !reference) RememberSceneFolder(Path.GetDirectoryName(path), log);
                }
                log($"Closed {kind} selection, file selected: {path != null}");
                done.TrySetResult(path);
            } catch (Exception error) {
                log(error.ToString());
                done.TrySetException(error);
            } finally {
                if (viewer != 0) Front(viewer);
                Interlocked.Exchange(ref Active, 0);
            }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        return done.Task;
    }
}
