using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

internal static class Launcher
{
    private const string Title = "灰柴照片工作室";
    private const string Url = "http://127.0.0.1:47197/";
    private const string MutexName = @"Local\HaishibaPhotoStudio-Desktop";
    private const string StopName = @"Local\HaishibaPhotoStudio-Stop";

    [STAThread]
    private static int Main(string[] arguments)
    {
        if (arguments.Length == 1 && arguments[0] == "--stop")
        {
            EventWaitHandle stop;
            if (!EventWaitHandle.TryOpenExisting(StopName, out stop)) return 0;
            using (stop) stop.Set();
            Mutex running;
            if (Mutex.TryOpenExisting(MutexName, out running))
            {
                using (running)
                {
                    try
                    {
                        if (!running.WaitOne(6000)) return 1;
                        running.ReleaseMutex();
                    }
                    catch (AbandonedMutexException) { running.ReleaseMutex(); }
                }
            }
            return 0;
        }

        bool headless = arguments.Length == 1 && arguments[0] == "--headless";
        bool created;
        using (var single = new Mutex(true, MutexName, out created))
        {
            if (!created)
            {
                if (!headless && WaitForStudio(null)) OpenBrowser();
                return 0;
            }
            try { return Run(headless); }
            catch (Exception ex)
            {
                if (!headless) MessageBox.Show(ex.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            finally { single.ReleaseMutex(); }
        }
    }

    private static int Run(bool headless)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        var options = new ProcessStartInfo(Path.Combine(root, @"runtime\node\node.exe"));
        options.Arguments = "outputs\\studio\\server.mjs";
        options.WorkingDirectory = root;
        options.UseShellExecute = false;
        options.CreateNoWindow = true;
        options.EnvironmentVariables["PHOTO_STUDIO_PORT"] = "47197";
        options.EnvironmentVariables["PHOTO_STUDIO_PYTHON"] = Path.Combine(root, @"runtime\python\python.exe");
        options.EnvironmentVariables["PHOTO_STUDIO_CONTROL"] = "1";
        options.EnvironmentVariables.Remove("NODE_PATH");
        options.EnvironmentVariables.Remove("NODE_OPTIONS");

        using (var stop = new EventWaitHandle(false, EventResetMode.AutoReset, StopName))
        using (Process backend = Process.Start(options))
        {
            try
            {
                if (!WaitForStudio(backend)) throw new InvalidOperationException("工作室無法啟動。請確認 47197 連接埠可用。");
                if (headless)
                {
                    while (!backend.HasExited && !stop.WaitOne(250)) { }
                    return 0;
                }
                Application.EnableVisualStyles();
                using (var tray = new NotifyIcon())
                using (var menu = new ContextMenuStrip())
                using (var timer = new System.Windows.Forms.Timer())
                {
                    menu.Items.Add("開啟工作室", null, delegate { OpenBrowser(); });
                    menu.Items.Add("結束工作室", null, delegate { Application.ExitThread(); });
                    tray.Icon = System.Drawing.SystemIcons.Application;
                    tray.Text = Title;
                    tray.ContextMenuStrip = menu;
                    tray.DoubleClick += delegate { OpenBrowser(); };
                    tray.Visible = true;
                    timer.Interval = 250;
                    timer.Tick += delegate { if (backend.HasExited || stop.WaitOne(0)) Application.ExitThread(); };
                    timer.Start();
                    OpenBrowser();
                    Application.Run();
                    tray.Visible = false;
                }
                return 0;
            }
            finally
            {
                if (!backend.HasExited) { backend.Kill(); backend.WaitForExit(5000); }
            }
        }
    }

    private static bool WaitForStudio(Process backend)
    {
        for (var attempt = 0; attempt < 45; attempt++)
        {
            if (backend != null && backend.HasExited) return false;
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(Url + "studio/status");
                request.Proxy = null;
                request.Timeout = 400;
                using (var response = request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream()))
                    if (reader.ReadToEnd().Contains("\"app\":\"haishiba-photo-studio\"")) return true;
            }
            catch (WebException) { }
            Thread.Sleep(175);
        }
        return false;
    }

    private static void OpenBrowser()
    {
        Process.Start(new ProcessStartInfo(Url + "?live=1") { UseShellExecute = true });
    }
}
