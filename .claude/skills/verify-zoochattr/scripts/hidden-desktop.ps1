# Runs a program on a Windows desktop of its own that is never shown, so none of its windows comes up on the owner's
# screen. verify.mjs starts the app with it, because Node cannot choose the desktop of a program.
#
#   hidden-desktop.ps1 <name for the desktop> <process id> <program> [arguments, without quotes in them]
#
# The name Default is the desktop that the owner sees. `launch --visible` uses it.
#
# Nobody can see or close such a window. So everything the program started ends together with the program, with this
# script, or with the process <process id>, whichever goes first. The exit code is the program's.
#
# Windows PowerShell 5.1 is part of Windows, so nothing has to be installed. It reads this file as ANSI: keep it ASCII.

$ErrorActionPreference = 'Stop'
# Under PowerShell 7 the environment lists modules that 5.1 cannot load.
$env:PSModulePath = "$PSHOME\Modules"

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class HiddenDesktop
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo
    {
        public int size;
        public string reserved, desktop, title;
        public int x, y, width, height, columns, rows, fill, flags;
        public short show, reservedSize;
        public IntPtr reservedData, input, output, error;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }

    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    [StructLayout(LayoutKind.Sequential)]
    struct JobLimits
    {
        public long processTime, jobTime;
        public int flags;
        public UIntPtr minimumWorkingSet, maximumWorkingSet;
        public int activeProcesses;
        public UIntPtr affinity;
        public int priority, scheduling;
        public ulong readCount, writeCount, otherCount, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }

    [DllImport("user32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObjectW(IntPtr security, string name);
    [DllImport("kernel32", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
    [DllImport("kernel32", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32")]
    static extern bool TerminateJobObject(IntPtr job, int code);
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string program, StringBuilder commandLine, IntPtr processSecurity, IntPtr threadSecurity,
        bool inheritHandles, int flags, IntPtr environment, string folder, ref StartupInfo startup, out ProcessInfo started);
    [DllImport("kernel32")]
    static extern bool TerminateProcess(IntPtr process, int code);
    [DllImport("kernel32")]
    static extern int ResumeThread(IntPtr thread);
    [DllImport("kernel32", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int id);
    [DllImport("kernel32")]
    static extern uint WaitForMultipleObjects(int count, IntPtr[] handles, bool all, uint milliseconds);
    [DllImport("kernel32")]
    static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport("kernel32")]
    static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32")]
    static extern bool SetHandleInformation(IntPtr handle, int mask, int flags);

    const uint AllDesktopRights = 0x1FF, Synchronize = 0x100000, Forever = 0xFFFFFFFF;
    const int ExtendedLimits = 9, KillOnJobClose = 0x2000, Suspended = 0x4, NoConsoleWindow = 0x8000000, UseStdHandles = 0x100;

    static void Check(bool done, string what)
    {
        if (!done) throw new Exception("Could not " + what + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
    }

    static IntPtr PassedOn(int which)
    {
        IntPtr handle = GetStdHandle(which);
        SetHandleInformation(handle, 1, 1);
        return handle;
    }

    public static int Run(string name, int guardId, string commandLine)
    {
        IntPtr guard = OpenProcess(Synchronize, false, guardId);
        Check(guard != IntPtr.Zero, "watch process " + guardId);
        Check(CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, AllDesktopRights, IntPtr.Zero) != IntPtr.Zero, "make a hidden desktop");

        // The job ends all its processes when its last handle closes, and that also happens when this script is killed.
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        JobLimits limits = new JobLimits();
        limits.flags = KillOnJobClose;
        Check(SetInformationJobObject(job, ExtendedLimits, ref limits, Marshal.SizeOf(limits)), "set up the job");

        StartupInfo startup = new StartupInfo();
        startup.size = Marshal.SizeOf(startup);
        startup.desktop = name;
        startup.flags = UseStdHandles;
        startup.input = PassedOn(-10);
        startup.output = PassedOn(-11);
        startup.error = PassedOn(-12);
        ProcessInfo started;
        Check(CreateProcessW(null, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, true, Suspended | NoConsoleWindow,
            IntPtr.Zero, null, ref startup, out started), "start " + commandLine);
        if (!AssignProcessToJobObject(job, started.process))
        {
            int error = Marshal.GetLastWin32Error();
            TerminateProcess(started.process, 1);
            throw new Exception("Could not tie the program to this script: " + new Win32Exception(error).Message);
        }
        ResumeThread(started.thread);

        WaitForMultipleObjects(2, new IntPtr[] { started.process, guard }, false, Forever);
        int code;
        GetExitCodeProcess(started.process, out code);
        TerminateJobObject(job, 1);
        return code;
    }
}
'@

$desktop, $guard, $command = $args
exit [HiddenDesktop]::Run($desktop, $guard, (($command | ForEach-Object { '"' + $_ + '"' }) -join ' '))
