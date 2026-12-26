using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace JueguinTray
{
    internal static class NativeMethods
    {
        public const int JobObjectExtendedLimitInformation = 9;
        public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetInformationJobObject(
            IntPtr hJob,
            int infoType,
            IntPtr lpJobObjectInfo,
            uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr hObject);

        [StructLayout(LayoutKind.Sequential)]
        public struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }
    }

    internal sealed class ProcessJob : IDisposable
    {
        private IntPtr _handle;

        public ProcessJob()
        {
            _handle = NativeMethods.CreateJobObject(IntPtr.Zero, null);
            if (_handle == IntPtr.Zero)
            {
                return;
            }

            NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION info =
                new NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = NativeMethods.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            int length = Marshal.SizeOf(typeof(NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                NativeMethods.SetInformationJobObject(
                    _handle,
                    NativeMethods.JobObjectExtendedLimitInformation,
                    ptr,
                    (uint)length);
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }

        public void AddProcess(Process process)
        {
            if (_handle == IntPtr.Zero || process == null)
            {
                return;
            }
            try
            {
                NativeMethods.AssignProcessToJobObject(_handle, process.Handle);
            }
            catch
            {
                // Best-effort: process may already belong to a non-nested job or have exited.
            }
        }

        public void Dispose()
        {
            if (_handle != IntPtr.Zero)
            {
                NativeMethods.CloseHandle(_handle);
                _handle = IntPtr.Zero;
            }
        }
    }

    internal enum ServerState
    {
        Stopped,
        Starting,
        Running,
        Stopping,
        Restarting
    }

    internal sealed class DarkColorTable : ProfessionalColorTable
    {
        private static readonly Color Bg = Color.FromArgb(24, 24, 28);
        private static readonly Color Hover = Color.FromArgb(42, 42, 50);
        private static readonly Color Border = Color.FromArgb(50, 50, 60);
        private static readonly Color Sep = Color.FromArgb(44, 44, 52);

        public override Color ToolStripDropDownBackground { get { return Bg; } }
        public override Color ImageMarginGradientBegin { get { return Bg; } }
        public override Color ImageMarginGradientMiddle { get { return Bg; } }
        public override Color ImageMarginGradientEnd { get { return Bg; } }
        public override Color MenuBorder { get { return Border; } }
        public override Color MenuItemBorder { get { return Hover; } }
        public override Color MenuItemSelected { get { return Hover; } }
        public override Color MenuItemSelectedGradientBegin { get { return Hover; } }
        public override Color MenuItemSelectedGradientEnd { get { return Hover; } }
        public override Color MenuItemPressedGradientBegin { get { return Hover; } }
        public override Color MenuItemPressedGradientEnd { get { return Hover; } }
        public override Color MenuStripGradientBegin { get { return Bg; } }
        public override Color MenuStripGradientEnd { get { return Bg; } }
        public override Color SeparatorDark { get { return Sep; } }
        public override Color SeparatorLight { get { return Sep; } }
        public override Color CheckBackground { get { return Color.FromArgb(36, 56, 44); } }
        public override Color CheckSelectedBackground { get { return Color.FromArgb(44, 72, 55); } }
        public override Color CheckPressedBackground { get { return Color.FromArgb(44, 72, 55); } }
    }

    internal sealed class DarkMenuRenderer : ToolStripProfessionalRenderer
    {
        private static readonly Color TextColor = Color.FromArgb(228, 228, 231);
        private static readonly Color DisabledColor = Color.FromArgb(120, 120, 130);
        private static readonly Color CheckColor = Color.FromArgb(34, 197, 94);
        private static readonly Color ArrowColor = Color.FromArgb(161, 161, 170);

        public DarkMenuRenderer()
            : base(new DarkColorTable())
        {
            RoundedEdges = false;
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            e.TextColor = e.Item.Enabled ? TextColor : DisabledColor;
            base.OnRenderItemText(e);
        }

        protected override void OnRenderArrow(ToolStripArrowRenderEventArgs e)
        {
            e.ArrowColor = e.Item.Enabled ? ArrowColor : DisabledColor;
            base.OnRenderArrow(e);
        }

        protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e)
        {
            Rectangle rect = e.ImageRectangle;
            rect.Inflate(-2, -2);
            using (GraphicsPath path = new GraphicsPath())
            {
                Graphics g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (Pen pen = new Pen(CheckColor, 2f))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    pen.LineJoin = LineJoin.Round;
                    PointF p1 = new PointF(rect.Left + rect.Width * 0.18f, rect.Top + rect.Height * 0.52f);
                    PointF p2 = new PointF(rect.Left + rect.Width * 0.42f, rect.Top + rect.Height * 0.76f);
                    PointF p3 = new PointF(rect.Left + rect.Width * 0.84f, rect.Top + rect.Height * 0.26f);
                    g.DrawLines(pen, new PointF[] { p1, p2, p3 });
                }
            }
        }
    }

    internal sealed class LogViewerForm : Form
    {
        private readonly TextBox _textBox;
        private readonly Button _copyBtn;
        private readonly Button _clearBtn;
        private readonly Action _onClear;

        public LogViewerForm(Action onClear)
        {
            _onClear = onClear;

            Text = "Jueguin Server Log";
            Size = new Size(760, 440);
            MinimumSize = new Size(460, 260);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(24, 24, 28);
            ForeColor = Color.FromArgb(228, 228, 231);
            Font = new Font("Segoe UI", 9f);

            Panel topBar = new Panel();
            topBar.Dock = DockStyle.Top;
            topBar.Height = 36;
            topBar.BackColor = Color.FromArgb(20, 20, 24);
            topBar.Padding = new Padding(8, 5, 8, 5);

            _copyBtn = CreateButton("Copy All");
            _copyBtn.Location = new Point(8, 6);
            _copyBtn.Click += delegate
            {
                try
                {
                    if (!string.IsNullOrEmpty(_textBox.Text))
                    {
                        Clipboard.SetText(_textBox.Text);
                    }
                }
                catch
                {
                    // Ignore clipboard contention errors.
                }
            };

            _clearBtn = CreateButton("Clear");
            _clearBtn.Location = new Point(92, 6);
            _clearBtn.Click += delegate
            {
                if (_onClear != null)
                {
                    _onClear();
                }
                _textBox.Clear();
            };

            topBar.Controls.Add(_copyBtn);
            topBar.Controls.Add(_clearBtn);

            _textBox = new TextBox();
            _textBox.Dock = DockStyle.Fill;
            _textBox.Multiline = true;
            _textBox.ReadOnly = true;
            _textBox.ScrollBars = ScrollBars.Both;
            _textBox.WordWrap = false;
            _textBox.BorderStyle = BorderStyle.None;
            _textBox.BackColor = Color.FromArgb(16, 16, 20);
            _textBox.ForeColor = Color.FromArgb(212, 212, 216);
            _textBox.Font = new Font("Consolas", 9f);

            Controls.Add(_textBox);
            Controls.Add(topBar);
        }

        private static Button CreateButton(string text)
        {
            Button btn = new Button();
            btn.Text = text;
            btn.Width = 76;
            btn.Height = 24;
            btn.FlatStyle = FlatStyle.Flat;
            btn.BackColor = Color.FromArgb(32, 32, 38);
            btn.ForeColor = Color.FromArgb(228, 228, 231);
            btn.FlatAppearance.BorderColor = Color.FromArgb(58, 58, 68);
            btn.FlatAppearance.MouseOverBackColor = Color.FromArgb(46, 46, 54);
            btn.Cursor = Cursors.Hand;
            return btn;
        }

        public void SetAllLines(string text)
        {
            _textBox.Text = text ?? string.Empty;
            ScrollToEnd();
        }

        public void AppendLineText(string line)
        {
            if (_textBox.TextLength > 0)
            {
                _textBox.AppendText(Environment.NewLine + line);
            }
            else
            {
                _textBox.AppendText(line);
            }
            if (_textBox.TextLength > 120000)
            {
                string current = _textBox.Text;
                int cut = current.IndexOf('\n', current.Length - 80000);
                if (cut > 0)
                {
                    _textBox.Text = current.Substring(cut + 1);
                }
            }
            ScrollToEnd();
        }

        private void ScrollToEnd()
        {
            _textBox.SelectionStart = _textBox.TextLength;
            _textBox.ScrollToCaret();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                return;
            }
            base.OnFormClosing(e);
        }
    }

    internal sealed class TrayApplicationContext : ApplicationContext
    {
        private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunValueName = "JueguinTray";
        private const int MaxLogLines = 500;
        private const int PollIntervalMs = 2500;
        private const int ReadyTimeoutMs = 15000;

        private static readonly Regex AnsiRegex = new Regex(@"\x1B\[[0-9;?]*[ -/]*[@-~]", RegexOptions.Compiled);

        private readonly string _projectRoot;
        private readonly int _port;
        private readonly string _exePath;
        private readonly EventWaitHandle _quitEvent;
        private readonly ProcessJob _job;
        private readonly Control _uiInvoker;

        private readonly NotifyIcon _notifyIcon;
        private readonly ContextMenuStrip _menu;
        private readonly ToolStripMenuItem _statusItem;
        private readonly ToolStripMenuItem _openGameItem;
        private readonly ToolStripMenuItem _openEditorItem;
        private readonly ToolStripMenuItem _startItem;
        private readonly ToolStripMenuItem _restartItem;
        private readonly ToolStripMenuItem _stopItem;
        private readonly ToolStripMenuItem _viewLogItem;
        private readonly ToolStripMenuItem _openFolderItem;
        private readonly ToolStripMenuItem _startupItem;
        private readonly ToolStripMenuItem _exitItem;

        private readonly Icon _iconStopped;
        private readonly Icon _iconStarting;
        private readonly Icon _iconRunning;

        private readonly System.Windows.Forms.Timer _pollTimer;
        private readonly object _stateLock = new object();
        private readonly object _logLock = new object();
        private readonly Queue<string> _logLines = new Queue<string>();

        private ServerState _state = ServerState.Stopped;
        private bool _isExternalServer;
        private Process _serverProcess;
        private string _pendingOpenPath;
        private bool _isPolling;
        private bool _exiting;
        private LogViewerForm _logForm;
        private Thread _quitListenerThread;

        public TrayApplicationContext(string projectRoot, int port, EventWaitHandle quitEvent)
        {
            _projectRoot = projectRoot;
            _port = port;
            _exePath = Application.ExecutablePath;
            _quitEvent = quitEvent;
            _job = new ProcessJob();

            // Invisible handle-created control so background threads can reliably marshal to the UI thread.
            _uiInvoker = new Control();
            IntPtr unusedHandle = _uiInvoker.Handle;
            if (unusedHandle == IntPtr.Zero)
            {
                throw new InvalidOperationException("Failed to create UI marshaling handle.");
            }

            _iconStopped = CreateTrayIcon(Color.FromArgb(113, 113, 122));
            _iconStarting = CreateTrayIcon(Color.FromArgb(245, 158, 11));
            _iconRunning = CreateTrayIcon(Color.FromArgb(34, 197, 94));

            _menu = new ContextMenuStrip();
            _menu.Renderer = new DarkMenuRenderer();
            _menu.ShowImageMargin = true;
            _menu.Opening += OnMenuOpening;

            _statusItem = new ToolStripMenuItem("Server: Checking...");
            _statusItem.Enabled = false;

            _openGameItem = new ToolStripMenuItem("Open Game");
            _openGameItem.Font = new Font(_menu.Font, FontStyle.Bold);
            _openGameItem.Click += delegate { OpenUrlOrStart("/"); };

            _openEditorItem = new ToolStripMenuItem("Open Editor");
            _openEditorItem.DropDownItems.Add(CreateEditorItem("Scene Editor", "/"));
            _openEditorItem.DropDownItems.Add(CreateEditorItem("Asset Catalog", "/catalog.html"));
            _openEditorItem.DropDownItems.Add(CreateEditorItem("Text Editor", "/texts.html"));
            _openEditorItem.DropDownItems.Add(CreateEditorItem("Sequence Editor", "/sequences.html"));
            _openEditorItem.DropDownItems.Add(CreateEditorItem("Sprite Editor", "/sprites.html"));
            ToolStripDropDownMenu subMenu = _openEditorItem.DropDown as ToolStripDropDownMenu;
            if (subMenu != null)
            {
                subMenu.Renderer = new DarkMenuRenderer();
            }

            _startItem = new ToolStripMenuItem("Start Server");
            _startItem.Click += delegate { RequestStartServer(null); };

            _restartItem = new ToolStripMenuItem("Restart Server");
            _restartItem.Click += delegate { RequestRestartServer(); };

            _stopItem = new ToolStripMenuItem("Stop Server");
            _stopItem.Click += delegate { RequestStopServer(); };

            _viewLogItem = new ToolStripMenuItem("View Server Log");
            _viewLogItem.Click += delegate { ShowLogWindow(); };

            _openFolderItem = new ToolStripMenuItem("Open Project Folder");
            _openFolderItem.Click += delegate { OpenProjectFolder(); };

            _startupItem = new ToolStripMenuItem("Start with Windows");
            _startupItem.CheckOnClick = false;
            _startupItem.Click += delegate { ToggleStartWithWindows(); };

            _exitItem = new ToolStripMenuItem("Exit");
            _exitItem.Click += delegate { ShutdownAndExit(); };

            _menu.Items.Add(_statusItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(_openGameItem);
            _menu.Items.Add(_openEditorItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(_startItem);
            _menu.Items.Add(_restartItem);
            _menu.Items.Add(_stopItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(_viewLogItem);
            _menu.Items.Add(_openFolderItem);
            _menu.Items.Add(_startupItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(_exitItem);

            _notifyIcon = new NotifyIcon();
            _notifyIcon.Icon = _iconStopped;
            _notifyIcon.ContextMenuStrip = _menu;
            _notifyIcon.Text = BuildTooltip(ServerState.Stopped);
            _notifyIcon.Visible = true;
            _notifyIcon.DoubleClick += delegate { OpenUrlOrStart("/"); };

            SystemEvents.SessionEnding += OnSessionEnding;

            StartQuitListener();
            RefreshMenuItems();
            TriggerStatusCheck();

            _pollTimer = new System.Windows.Forms.Timer();
            _pollTimer.Interval = PollIntervalMs;
            _pollTimer.Tick += delegate { TriggerStatusCheck(); };
            _pollTimer.Start();

            AppendLog(string.Format("[tray] Started. Project root: {0} | Port: {1}", _projectRoot, _port));
        }

        private ToolStripMenuItem CreateEditorItem(string label, string path)
        {
            ToolStripMenuItem item = new ToolStripMenuItem(label);
            item.Click += delegate { OpenUrlOrStart(path); };
            return item;
        }

        private void StartQuitListener()
        {
            _quitListenerThread = new Thread(delegate()
            {
                try
                {
                    _quitEvent.WaitOne();
                }
                catch
                {
                    return;
                }
                RunOnUi(delegate { ShutdownAndExit(); });
            });
            _quitListenerThread.IsBackground = true;
            _quitListenerThread.Name = "JueguinTrayQuitListener";
            _quitListenerThread.Start();
        }

        private void OnSessionEnding(object sender, SessionEndingEventArgs e)
        {
            try
            {
                StopManagedServerOnlySync();
                _notifyIcon.Visible = false;
            }
            catch
            {
                // Ignore errors during OS shutdown.
            }
        }

        private void OnMenuOpening(object sender, System.ComponentModel.CancelEventArgs e)
        {
            RefreshMenuItems();
        }

        private void RefreshMenuItems()
        {
            ServerState state;
            bool external;
            lock (_stateLock)
            {
                state = _state;
                external = _isExternalServer;
            }

            switch (state)
            {
                case ServerState.Running:
                    _statusItem.Text = external
                        ? string.Format("Server: Running (external, port {0})", _port)
                        : string.Format("Server: Running (port {0})", _port);
                    _notifyIcon.Icon = _iconRunning;
                    break;
                case ServerState.Starting:
                    _statusItem.Text = "Server: Starting...";
                    _notifyIcon.Icon = _iconStarting;
                    break;
                case ServerState.Restarting:
                    _statusItem.Text = "Server: Restarting...";
                    _notifyIcon.Icon = _iconStarting;
                    break;
                case ServerState.Stopping:
                    _statusItem.Text = "Server: Stopping...";
                    _notifyIcon.Icon = _iconStarting;
                    break;
                default:
                    _statusItem.Text = "Server: Stopped";
                    _notifyIcon.Icon = _iconStopped;
                    break;
            }

            _notifyIcon.Text = BuildTooltip(state);

            bool isStopped = state == ServerState.Stopped;
            bool isRunning = state == ServerState.Running;

            _startItem.Visible = isStopped;
            _startItem.Enabled = isStopped;

            _restartItem.Visible = isRunning;
            _restartItem.Enabled = isRunning;

            _stopItem.Visible = isRunning;
            _stopItem.Enabled = isRunning;

            _startupItem.Checked = IsStartWithWindowsEnabled();
        }

        private string BuildTooltip(ServerState state)
        {
            string text;
            switch (state)
            {
                case ServerState.Running:
                    text = string.Format("Jueguin Server - Running (localhost:{0})", _port);
                    break;
                case ServerState.Starting:
                    text = "Jueguin Server - Starting...";
                    break;
                case ServerState.Restarting:
                    text = "Jueguin Server - Restarting...";
                    break;
                case ServerState.Stopping:
                    text = "Jueguin Server - Stopping...";
                    break;
                default:
                    text = "Jueguin Server - Stopped";
                    break;
            }
            if (text.Length > 63)
            {
                text = text.Substring(0, 63);
            }
            return text;
        }

        private void SetState(ServerState newState, bool external)
        {
            lock (_stateLock)
            {
                _state = newState;
                _isExternalServer = external;
            }
            RunOnUi(delegate { RefreshMenuItems(); });
        }

        private void OpenUrlOrStart(string relativePath)
        {
            ServerState current;
            lock (_stateLock)
            {
                current = _state;
                if (current == ServerState.Starting || current == ServerState.Restarting)
                {
                    _pendingOpenPath = relativePath;
                    return;
                }
            }

            if (current == ServerState.Running)
            {
                if (IsPortOpen(_port))
                {
                    OpenBrowser(relativePath);
                    return;
                }
                SetState(ServerState.Stopped, false);
            }

            if (current == ServerState.Stopping)
            {
                lock (_stateLock)
                {
                    _pendingOpenPath = relativePath;
                }
                return;
            }

            RequestStartServer(relativePath);
        }

        private void RequestStartServer(string openPathWhenReady)
        {
            lock (_stateLock)
            {
                if (_exiting)
                {
                    return;
                }
                if (_state == ServerState.Starting || _state == ServerState.Restarting || _state == ServerState.Stopping)
                {
                    if (!string.IsNullOrEmpty(openPathWhenReady))
                    {
                        _pendingOpenPath = openPathWhenReady;
                    }
                    return;
                }
                if (!string.IsNullOrEmpty(openPathWhenReady))
                {
                    _pendingOpenPath = openPathWhenReady;
                }
                _state = ServerState.Starting;
                _isExternalServer = false;
            }

            RunOnUi(delegate { RefreshMenuItems(); });
            ThreadPool.QueueUserWorkItem(delegate { StartServerWorker(); });
        }

        private void StartServerWorker()
        {
            try
            {
                // Re-check port in case an external server is already listening.
                if (IsPortOpen(_port))
                {
                    AppendLog(string.Format("[tray] Detected existing server listening on port {0}.", _port));
                    SetState(ServerState.Running, true);
                    FlushPendingBrowserOpen();
                    return;
                }

                string nodeExe = FindNodeExecutable();
                if (string.IsNullOrEmpty(nodeExe))
                {
                    FailStart("Could not locate node.exe. Please install Node.js or add it to PATH.");
                    return;
                }

                string viteJs = Path.Combine(_projectRoot, "node_modules", "vite", "bin", "vite.js");
                if (!File.Exists(viteJs))
                {
                    FailStart("Vite not found at: " + viteJs + ". Run npm.cmd install first.");
                    return;
                }

                string nodeDir = Path.GetDirectoryName(nodeExe);
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = nodeExe;
                psi.Arguments = string.Format("\"{0}\" --port {1} --strictPort", viteJs, _port);
                psi.WorkingDirectory = _projectRoot;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = Encoding.UTF8;
                psi.StandardErrorEncoding = Encoding.UTF8;

                string existingPath = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
                psi.EnvironmentVariables["PATH"] = nodeDir + ";" + existingPath;
                psi.EnvironmentVariables["NO_COLOR"] = "1";

                AppendLog(string.Format("[tray] Starting Vite: \"{0}\" {1}", psi.FileName, psi.Arguments));

                Process proc = new Process();
                proc.StartInfo = psi;
                proc.EnableRaisingEvents = true;
                proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data))
                    {
                        AppendLog(e.Data);
                    }
                };
                proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data))
                    {
                        AppendLog("[stderr] " + e.Data);
                    }
                };
                proc.Exited += OnManagedProcessExited;

                bool started = proc.Start();
                if (!started)
                {
                    proc.Dispose();
                    FailStart("Failed to start the Vite dev server process.");
                    return;
                }

                _job.AddProcess(proc);
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();

                lock (_stateLock)
                {
                    _serverProcess = proc;
                }

                bool ready = WaitForServerReady(proc, _port, ReadyTimeoutMs);
                if (!ready)
                {
                    bool exited = true;
                    try
                    {
                        exited = proc.HasExited;
                    }
                    catch
                    {
                        exited = true;
                    }

                    if (exited)
                    {
                        FailStart("Vite exited before becoming ready. Check 'View Server Log' for details.");
                    }
                    else
                    {
                        StopServerSync();
                        FailStart(string.Format("Timed out waiting for server on port {0}. Check 'View Server Log'.", _port));
                    }
                    return;
                }

                AppendLog(string.Format("[tray] Server is ready at http://localhost:{0}/", _port));
                SetState(ServerState.Running, false);
                FlushPendingBrowserOpen();
            }
            catch (Exception ex)
            {
                FailStart("Error starting server: " + ex.Message);
            }
        }

        private void OnManagedProcessExited(object sender, EventArgs e)
        {
            Process proc = sender as Process;
            int exitCode = -1;
            try
            {
                if (proc != null)
                {
                    exitCode = proc.ExitCode;
                }
            }
            catch
            {
                exitCode = -1;
            }

            bool wasActive = false;
            lock (_stateLock)
            {
                if (_serverProcess == proc)
                {
                    _serverProcess = null;
                    if (_state == ServerState.Running)
                    {
                        _state = ServerState.Stopped;
                        _isExternalServer = false;
                        wasActive = true;
                    }
                }
            }

            AppendLog(string.Format("[tray] Server process exited (code {0}).", exitCode));
            if (wasActive)
            {
                RunOnUi(delegate { RefreshMenuItems(); });
            }
        }

        private void FailStart(string message)
        {
            AppendLog("[tray] ERROR: " + message);
            lock (_stateLock)
            {
                _pendingOpenPath = null;
                _state = ServerState.Stopped;
                _isExternalServer = false;
            }
            RunOnUi(delegate
            {
                RefreshMenuItems();
                if (!_exiting)
                {
                    _notifyIcon.ShowBalloonTip(4000, "Jueguin Server", message, ToolTipIcon.Error);
                }
            });
        }

        private void FlushPendingBrowserOpen()
        {
            string pathToOpen = null;
            lock (_stateLock)
            {
                if (!string.IsNullOrEmpty(_pendingOpenPath))
                {
                    pathToOpen = _pendingOpenPath;
                    _pendingOpenPath = null;
                }
            }
            if (!string.IsNullOrEmpty(pathToOpen))
            {
                OpenBrowser(pathToOpen);
            }
        }

        private void RequestStopServer()
        {
            lock (_stateLock)
            {
                if (_state != ServerState.Running)
                {
                    return;
                }
                _pendingOpenPath = null;
                _state = ServerState.Stopping;
            }
            RunOnUi(delegate { RefreshMenuItems(); });

            ThreadPool.QueueUserWorkItem(delegate
            {
                string error = StopServerSync();
                bool stillOpen = IsPortOpen(_port);
                if (stillOpen && !string.IsNullOrEmpty(error))
                {
                    AppendLog("[tray] ERROR: " + error);
                    SetState(ServerState.Running, true);
                    RunOnUi(delegate
                    {
                        if (!_exiting)
                        {
                            _notifyIcon.ShowBalloonTip(4000, "Jueguin Server", error, ToolTipIcon.Error);
                        }
                    });
                    return;
                }
                SetState(ServerState.Stopped, false);
            });
        }

        private void RequestRestartServer()
        {
            lock (_stateLock)
            {
                if (_exiting || _state == ServerState.Restarting || _state == ServerState.Starting || _state == ServerState.Stopping)
                {
                    return;
                }
                _state = ServerState.Restarting;
            }
            RunOnUi(delegate { RefreshMenuItems(); });

            ThreadPool.QueueUserWorkItem(delegate
            {
                AppendLog("[tray] Restarting server...");
                string error = StopServerSync();
                if (IsPortOpen(_port) && !string.IsNullOrEmpty(error))
                {
                    AppendLog("[tray] ERROR: " + error);
                    SetState(ServerState.Running, true);
                    RunOnUi(delegate
                    {
                        if (!_exiting)
                        {
                            _notifyIcon.ShowBalloonTip(4000, "Jueguin Server", error, ToolTipIcon.Error);
                        }
                    });
                    return;
                }
                StartServerWorker();
            });
        }

        private string StopServerSync()
        {
            Process managed;
            lock (_stateLock)
            {
                managed = _serverProcess;
                _serverProcess = null;
            }

            if (managed != null)
            {
                int pid = -1;
                bool exited = false;
                try
                {
                    exited = managed.HasExited;
                    if (!exited)
                    {
                        pid = managed.Id;
                    }
                }
                catch
                {
                    exited = true;
                }

                if (!exited && pid > 0)
                {
                    AppendLog(string.Format("[tray] Stopping managed server (PID {0})...", pid));
                    KillProcessTree(pid);
                    try
                    {
                        if (!managed.WaitForExit(4000))
                        {
                            managed.Kill();
                            managed.WaitForExit(1000);
                        }
                    }
                    catch
                    {
                        // Process may already be gone.
                    }
                }
                try
                {
                    managed.Dispose();
                }
                catch
                {
                    // Ignore dispose race.
                }
            }
            else if (IsPortOpen(_port))
            {
                List<int> pids = FindListeningPids(_port);
                bool killedAny = false;
                foreach (int pid in pids)
                {
                    if (IsNodeProcess(pid))
                    {
                        AppendLog(string.Format("[tray] Stopping external node server (PID {0})...", pid));
                        KillProcessTree(pid);
                        killedAny = true;
                    }
                    else
                    {
                        string procName = GetProcessName(pid);
                        return string.Format(
                            "Port {0} is in use by '{1}' (PID {2}), not Node.js. Refusing to kill it.",
                            _port, procName, pid);
                    }
                }
                if (!killedAny && IsPortOpen(_port))
                {
                    return string.Format("Could not find the Node.js process listening on port {0}.", _port);
                }
            }

            // Wait up to 5s for the port to be released.
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(5000);
            while (DateTime.UtcNow < deadline && IsPortOpen(_port))
            {
                Thread.Sleep(150);
            }

            if (!IsPortOpen(_port))
            {
                AppendLog("[tray] Server stopped.");
                return null;
            }
            return string.Format("Port {0} is still open after stopping.", _port);
        }

        private void StopManagedServerOnlySync()
        {
            Process managed;
            lock (_stateLock)
            {
                managed = _serverProcess;
                _serverProcess = null;
            }

            if (managed == null)
            {
                return;
            }

            try
            {
                if (!managed.HasExited)
                {
                    int pid = managed.Id;
                    KillProcessTree(pid);
                    if (!managed.WaitForExit(3000))
                    {
                        managed.Kill();
                    }
                }
            }
            catch
            {
                // Ignore cleanup errors during exit.
            }
            finally
            {
                try
                {
                    managed.Dispose();
                }
                catch
                {
                }
            }
        }

        private void TriggerStatusCheck()
        {
            lock (_stateLock)
            {
                if (_exiting || _isPolling)
                {
                    return;
                }
                if (_state == ServerState.Starting || _state == ServerState.Stopping || _state == ServerState.Restarting)
                {
                    return;
                }
                _isPolling = true;
            }

            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    bool portOpen = IsPortOpen(_port);
                    bool changed = false;
                    lock (_stateLock)
                    {
                        if (_state == ServerState.Starting || _state == ServerState.Stopping || _state == ServerState.Restarting)
                        {
                            return;
                        }

                        bool managedAlive = false;
                        if (_serverProcess != null)
                        {
                            try
                            {
                                managedAlive = !_serverProcess.HasExited;
                            }
                            catch
                            {
                                managedAlive = false;
                            }
                            if (!managedAlive)
                            {
                                _serverProcess = null;
                            }
                        }

                        if (portOpen)
                        {
                            ServerState targetState = ServerState.Running;
                            bool targetExternal = !managedAlive;
                            if (_state != targetState || _isExternalServer != targetExternal)
                            {
                                _state = targetState;
                                _isExternalServer = targetExternal;
                                changed = true;
                            }
                        }
                        else if (!managedAlive)
                        {
                            if (_state != ServerState.Stopped || _isExternalServer)
                            {
                                _state = ServerState.Stopped;
                                _isExternalServer = false;
                                changed = true;
                            }
                        }
                    }

                    if (changed)
                    {
                        RunOnUi(delegate { RefreshMenuItems(); });
                    }
                }
                finally
                {
                    lock (_stateLock)
                    {
                        _isPolling = false;
                    }
                }
            });
        }

        private void OpenBrowser(string relativePath)
        {
            string url = string.Format("http://localhost:{0}{1}", _port, relativePath);
            AppendLog("[tray] Opening browser: " + url);
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = url;
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch (Exception ex)
            {
                AppendLog("[tray] Failed to open browser: " + ex.Message);
                RunOnUi(delegate
                {
                    _notifyIcon.ShowBalloonTip(4000, "Jueguin Server", "Failed to open browser: " + ex.Message, ToolTipIcon.Error);
                });
            }
        }

        private void OpenProjectFolder()
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "explorer.exe";
                psi.Arguments = string.Format("\"{0}\"", _projectRoot);
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch (Exception ex)
            {
                AppendLog("[tray] Failed to open project folder: " + ex.Message);
            }
        }

        private void ShowLogWindow()
        {
            if (_logForm == null || _logForm.IsDisposed)
            {
                _logForm = new LogViewerForm(delegate
                {
                    lock (_logLock)
                    {
                        _logLines.Clear();
                    }
                });
                _logForm.Icon = _notifyIcon.Icon;
            }
            _logForm.SetAllLines(GetAllLogs());
            if (!_logForm.Visible)
            {
                _logForm.Show();
            }
            if (_logForm.WindowState == FormWindowState.Minimized)
            {
                _logForm.WindowState = FormWindowState.Normal;
            }
            _logForm.Activate();
        }

        private string GetAllLogs()
        {
            lock (_logLock)
            {
                StringBuilder sb = new StringBuilder();
                foreach (string line in _logLines)
                {
                    if (sb.Length > 0)
                    {
                        sb.AppendLine();
                    }
                    sb.Append(line);
                }
                return sb.ToString();
            }
        }

        private void AppendLog(string rawLine)
        {
            string clean = AnsiRegex.Replace(rawLine ?? string.Empty, string.Empty);
            lock (_logLock)
            {
                _logLines.Enqueue(clean);
                while (_logLines.Count > MaxLogLines)
                {
                    _logLines.Dequeue();
                }
            }

            LogViewerForm form = _logForm;
            if (form != null && !form.IsDisposed && form.Visible)
            {
                RunOnUi(delegate
                {
                    if (!form.IsDisposed && form.Visible)
                    {
                        form.AppendLineText(clean);
                    }
                });
            }
        }

        private bool IsStartWithWindowsEnabled()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, false))
                {
                    if (key == null)
                    {
                        return false;
                    }
                    string val = key.GetValue(RunValueName) as string;
                    if (string.IsNullOrEmpty(val))
                    {
                        return false;
                    }
                    string normalized = val.Trim().Trim('"');
                    return string.Equals(normalized, _exePath, StringComparison.OrdinalIgnoreCase);
                }
            }
            catch
            {
                return false;
            }
        }

        private void ToggleStartWithWindows()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true))
                {
                    if (key == null)
                    {
                        return;
                    }
                    if (IsStartWithWindowsEnabled())
                    {
                        key.DeleteValue(RunValueName, false);
                        AppendLog("[tray] Disabled Start with Windows.");
                    }
                    else
                    {
                        key.SetValue(RunValueName, "\"" + _exePath + "\"", RegistryValueKind.String);
                        AppendLog("[tray] Enabled Start with Windows.");
                    }
                }
                RefreshMenuItems();
            }
            catch (Exception ex)
            {
                AppendLog("[tray] Failed to update startup registry entry: " + ex.Message);
                _notifyIcon.ShowBalloonTip(4000, "Jueguin Server", "Failed to update startup setting: " + ex.Message, ToolTipIcon.Error);
            }
        }

        private void ShutdownAndExit()
        {
            lock (_stateLock)
            {
                if (_exiting)
                {
                    return;
                }
                _exiting = true;
            }

            try
            {
                _pollTimer.Stop();
            }
            catch
            {
            }

            try
            {
                _notifyIcon.Visible = false;
            }
            catch
            {
            }

            StopManagedServerOnlySync();

            try
            {
                SystemEvents.SessionEnding -= OnSessionEnding;
            }
            catch
            {
            }

            if (_logForm != null && !_logForm.IsDisposed)
            {
                try
                {
                    _logForm.Dispose();
                }
                catch
                {
                }
            }

            _notifyIcon.Dispose();
            _menu.Dispose();
            _iconStopped.Dispose();
            _iconStarting.Dispose();
            _iconRunning.Dispose();
            _job.Dispose();
            _uiInvoker.Dispose();

            ExitThread();
        }

        private void RunOnUi(Action action)
        {
            if (_exiting && _uiInvoker.IsDisposed)
            {
                return;
            }
            try
            {
                if (_uiInvoker.IsHandleCreated && !_uiInvoker.IsDisposed)
                {
                    if (_uiInvoker.InvokeRequired)
                    {
                        _uiInvoker.BeginInvoke(action);
                    }
                    else
                    {
                        action();
                    }
                }
            }
            catch
            {
                // Ignore race during shutdown.
            }
        }

        private static Icon CreateTrayIcon(Color dotColor)
        {
            const int size = 32;
            using (Bitmap bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                    g.Clear(Color.Transparent);

                    using (GraphicsPath bgPath = RoundedRect(new Rectangle(1, 1, 29, 29), 6))
                    using (SolidBrush bgBrush = new SolidBrush(Color.FromArgb(24, 24, 28)))
                    using (Pen borderPen = new Pen(Color.FromArgb(58, 58, 68), 1.5f))
                    {
                        g.FillPath(bgBrush, bgPath);
                        g.DrawPath(borderPen, bgPath);
                    }

                    using (Font font = new Font("Segoe UI", 16f, FontStyle.Bold, GraphicsUnit.Pixel))
                    using (SolidBrush textBrush = new SolidBrush(Color.FromArgb(236, 236, 240)))
                    {
                        StringFormat sf = new StringFormat();
                        sf.Alignment = StringAlignment.Center;
                        sf.LineAlignment = StringAlignment.Center;
                        g.DrawString("J", font, textBrush, new RectangleF(0f, 0f, 30f, 30f), sf);
                        sf.Dispose();
                    }

                    // Status dot in the bottom-right corner with a dark cutout ring.
                    using (SolidBrush ringBrush = new SolidBrush(Color.FromArgb(24, 24, 28)))
                    using (SolidBrush dotBrush = new SolidBrush(dotColor))
                    {
                        g.FillEllipse(ringBrush, 19, 19, 12, 12);
                        g.FillEllipse(dotBrush, 21, 21, 8, 8);
                    }
                }

                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    using (Icon temp = Icon.FromHandle(hIcon))
                    {
                        return (Icon)temp.Clone();
                    }
                }
                finally
                {
                    NativeMethods.DestroyIcon(hIcon);
                }
            }
        }

        private static GraphicsPath RoundedRect(Rectangle bounds, int radius)
        {
            int d = radius * 2;
            GraphicsPath path = new GraphicsPath();
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        private static string FindNodeExecutable()
        {
            string[] pathSources = new string[]
            {
                Environment.GetEnvironmentVariable("PATH", EnvironmentVariableTarget.Process),
                Environment.GetEnvironmentVariable("PATH", EnvironmentVariableTarget.User),
                Environment.GetEnvironmentVariable("PATH", EnvironmentVariableTarget.Machine)
            };

            foreach (string rawPath in pathSources)
            {
                if (string.IsNullOrEmpty(rawPath))
                {
                    continue;
                }
                string[] parts = rawPath.Split(';');
                foreach (string rawDir in parts)
                {
                    // Trim whitespace and stray quotes from PATH segments.
                    string dir = rawDir.Trim().Trim('"').Trim();
                    if (string.IsNullOrEmpty(dir))
                    {
                        continue;
                    }
                    try
                    {
                        string candidate = Path.Combine(dir, "node.exe");
                        if (File.Exists(candidate))
                        {
                            return candidate;
                        }
                    }
                    catch
                    {
                        // Ignore invalid PATH entries.
                    }
                }
            }

            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] fallbacks = new string[]
            {
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Program Files (x86)\nodejs\node.exe",
                Path.Combine(localAppData, @"Programs\nodejs\node.exe")
            };

            foreach (string fb in fallbacks)
            {
                try
                {
                    if (File.Exists(fb))
                    {
                        return fb;
                    }
                }
                catch
                {
                }
            }

            return null;
        }

        private static bool IsPortOpen(int port)
        {
            return TryTcpConnect(IPAddress.Loopback, port, 150) ||
                   TryTcpConnect(IPAddress.IPv6Loopback, port, 150);
        }

        private static bool TryTcpConnect(IPAddress addr, int port, int timeoutMs)
        {
            TcpClient client = null;
            try
            {
                client = new TcpClient(addr.AddressFamily);
                IAsyncResult ar = client.BeginConnect(addr, port, null, null);
                bool signaled = ar.AsyncWaitHandle.WaitOne(timeoutMs, false);
                if (!signaled)
                {
                    return false;
                }
                client.EndConnect(ar);
                return true;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (client != null)
                {
                    try
                    {
                        client.Close();
                    }
                    catch
                    {
                    }
                }
            }
        }

        private static bool WaitForServerReady(Process proc, int port, int timeoutMs)
        {
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            while (DateTime.UtcNow < deadline)
            {
                try
                {
                    if (proc.HasExited)
                    {
                        return false;
                    }
                }
                catch
                {
                    return false;
                }

                if (ProbeHttp(string.Format("http://127.0.0.1:{0}/", port)) ||
                    ProbeHttp(string.Format("http://[::1]:{0}/", port)) ||
                    IsPortOpen(port))
                {
                    // If HTTP already responded, we are ready immediately; otherwise verify once more via HTTP.
                    if (ProbeHttp(string.Format("http://127.0.0.1:{0}/", port)) ||
                        ProbeHttp(string.Format("http://[::1]:{0}/", port)))
                    {
                        return true;
                    }
                }

                Thread.Sleep(150);
            }
            return IsPortOpen(port);
        }

        private static bool ProbeHttp(string url)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "HEAD";
                req.Timeout = 400;
                req.ReadWriteTimeout = 400;
                req.Proxy = null;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    return (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 500;
                }
            }
            catch (WebException ex)
            {
                if (ex.Response != null)
                {
                    ex.Response.Close();
                    return true;
                }
                return false;
            }
            catch
            {
                return false;
            }
        }

        private static List<int> FindListeningPids(int port)
        {
            List<int> pids = new List<int>();
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "netstat.exe";
                psi.Arguments = "-ano -p TCP";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;

                using (Process p = Process.Start(psi))
                {
                    string output = p.StandardOutput.ReadToEnd();
                    p.WaitForExit(3000);

                    string suffix = ":" + port.ToString();
                    string[] lines = output.Split(new char[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                    foreach (string line in lines)
                    {
                        if (line.IndexOf("LISTENING", StringComparison.OrdinalIgnoreCase) < 0)
                        {
                            continue;
                        }
                        string[] cols = line.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                        if (cols.Length < 5)
                        {
                            continue;
                        }
                        string localAddr = cols[1];
                        if (!localAddr.EndsWith(suffix, StringComparison.Ordinal))
                        {
                            continue;
                        }
                        int pid;
                        if (int.TryParse(cols[cols.Length - 1], out pid) && pid > 0 && !pids.Contains(pid))
                        {
                            pids.Add(pid);
                        }
                    }
                }
            }
            catch
            {
            }
            return pids;
        }

        private static string GetProcessName(int pid)
        {
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    return p.ProcessName;
                }
            }
            catch
            {
                return "unknown";
            }
        }

        private static bool IsNodeProcess(int pid)
        {
            string name = GetProcessName(pid);
            return string.Equals(name, "node", StringComparison.OrdinalIgnoreCase);
        }

        private static void KillProcessTree(int pid)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "taskkill.exe";
                psi.Arguments = string.Format("/PID {0} /T /F", pid);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                using (Process killer = Process.Start(psi))
                {
                    killer.WaitForExit(4000);
                }
            }
            catch
            {
                // Fallback handled by caller.
            }
        }
    }

    internal static class Program
    {
        private const string MutexName = @"Local\JueguinTray_Singleton";
        private const string QuitEventName = @"Local\JueguinTray_QuitEvent";

        [STAThread]
        private static int Main(string[] args)
        {
            bool quitMode = false;
            int port = 5173;
            string rootOverride = null;

            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                if (string.Equals(arg, "--quit", StringComparison.OrdinalIgnoreCase))
                {
                    quitMode = true;
                }
                else if (string.Equals(arg, "--port", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    int parsed;
                    if (int.TryParse(args[++i], out parsed) && parsed > 0 && parsed <= 65535)
                    {
                        port = parsed;
                    }
                }
                else if (string.Equals(arg, "--root", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    rootOverride = args[++i];
                }
            }

            if (quitMode)
            {
                SignalExistingQuit();
                return 0;
            }

            try
            {
                NativeMethods.SetProcessDPIAware();
            }
            catch
            {
                // Older Windows versions may not expose this API.
            }

            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    return 0;
                }

                string projectRoot = ResolveProjectRoot(rootOverride);
                if (string.IsNullOrEmpty(projectRoot))
                {
                    MessageBox.Show(
                        "Could not find the Jueguin project root (expected package.json and vite.config.ts).",
                        "Jueguin Tray",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                    return 1;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                using (EventWaitHandle quitEvent = new EventWaitHandle(false, EventResetMode.ManualReset, QuitEventName))
                {
                    quitEvent.Reset();
                    using (TrayApplicationContext context = new TrayApplicationContext(projectRoot, port, quitEvent))
                    {
                        Application.Run(context);
                    }
                }
            }

            return 0;
        }

        private static void SignalExistingQuit()
        {
            try
            {
                EventWaitHandle quitEvent = EventWaitHandle.OpenExisting(QuitEventName);
                try
                {
                    quitEvent.Set();
                }
                finally
                {
                    quitEvent.Close();
                }
            }
            catch (WaitHandleCannotBeOpenedException)
            {
                // No running instance.
                return;
            }
            catch
            {
                return;
            }

            // Wait up to 5 seconds for the existing instance to release its singleton mutex.
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(5000);
            while (DateTime.UtcNow < deadline)
            {
                try
                {
                    Mutex existing = Mutex.OpenExisting(MutexName);
                    existing.Close();
                    Thread.Sleep(150);
                }
                catch (WaitHandleCannotBeOpenedException)
                {
                    return;
                }
                catch
                {
                    Thread.Sleep(150);
                }
            }
        }

        private static string ResolveProjectRoot(string overridePath)
        {
            if (!string.IsNullOrEmpty(overridePath))
            {
                string full = Path.GetFullPath(overridePath);
                if (IsProjectRoot(full))
                {
                    return full;
                }
                return null;
            }

            DirectoryInfo dir = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
            while (dir != null)
            {
                if (IsProjectRoot(dir.FullName))
                {
                    return dir.FullName;
                }
                dir = dir.Parent;
            }
            return null;
        }

        private static bool IsProjectRoot(string path)
        {
            try
            {
                return File.Exists(Path.Combine(path, "package.json")) &&
                       File.Exists(Path.Combine(path, "vite.config.ts"));
            }
            catch
            {
                return false;
            }
        }
    }
}
