import { spawnSync } from 'node:child_process'
import { buildScrubbedChildEnvironment } from './child-environment-policy.js'

export const WINDOWS_JOB_READY_PREFIX = '__AI_FACTORY_WINDOWS_JOB_READY__:'

const WINDOWS_JOB_RUNNER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$source = @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace AiFactory.NativeBoundary
{
    public static class WindowsJobRunner
    {
        private const uint CREATE_SUSPENDED = 0x00000004;
        private const uint CREATE_NO_WINDOW = 0x08000000;
        private const uint STARTF_USESTDHANDLES = 0x00000100;
        private const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
        private const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
        private const uint GENERIC_READ = 0x80000000;
        private const uint FILE_SHARE_READ = 0x00000001;
        private const uint FILE_SHARE_WRITE = 0x00000002;
        private const uint OPEN_EXISTING = 3;
        private const uint HANDLE_FLAG_INHERIT = 0x00000001;
        private const uint WAIT_OBJECT_0 = 0;
        private const uint WAIT_TIMEOUT = 258;
        private const int STD_OUTPUT_HANDLE = -11;
        private const int STD_ERROR_HANDLE = -12;
        private static readonly IntPtr InvalidHandleValue = new IntPtr(-1);

        [StructLayout(LayoutKind.Sequential)]
        private struct SECURITY_ATTRIBUTES
        {
            public int nLength;
            public IntPtr lpSecurityDescriptor;
            [MarshalAs(UnmanagedType.Bool)] public bool bInheritHandle;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct STARTUPINFO
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public uint dwX;
            public uint dwY;
            public uint dwXSize;
            public uint dwYSize;
            public uint dwXCountChars;
            public uint dwYCountChars;
            public uint dwFillAttribute;
            public uint dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROCESS_INFORMATION
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public uint dwProcessId;
            public uint dwThreadId;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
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
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
        {
            public long TotalUserTime;
            public long TotalKernelTime;
            public long ThisPeriodTotalUserTime;
            public long ThisPeriodTotalKernelTime;
            public uint TotalPageFaultCount;
            public uint TotalProcesses;
            public uint ActiveProcesses;
            public uint TotalTerminatedProcesses;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr securityAttributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetInformationJobObject(
            IntPtr job,
            int informationClass,
            ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION information,
            uint informationLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool QueryInformationJobObject(
            IntPtr job,
            int informationClass,
            out JOBOBJECT_BASIC_ACCOUNTING_INFORMATION information,
            uint informationLength,
            IntPtr returnLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool TerminateJobObject(IntPtr job, uint exitCode);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CreateProcess(
            string applicationName,
            StringBuilder commandLine,
            IntPtr processAttributes,
            IntPtr threadAttributes,
            [MarshalAs(UnmanagedType.Bool)] bool inheritHandles,
            uint creationFlags,
            IntPtr environment,
            string currentDirectory,
            ref STARTUPINFO startupInfo,
            out PROCESS_INFORMATION processInformation);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateFile(
            string fileName,
            uint desiredAccess,
            uint shareMode,
            ref SECURITY_ATTRIBUTES securityAttributes,
            uint creationDisposition,
            uint flagsAndAttributes,
            IntPtr templateFile);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetStdHandle(int standardHandle);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint ResumeThread(IntPtr thread);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool TerminateProcess(IntPtr process, uint exitCode);

        [DllImport("kernel32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr handle);

        private static void ThrowLastError(string operation)
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), operation + " failed");
        }

        private static string QuoteArgument(string value)
        {
            if (value == null) value = String.Empty;
            if (value.Length > 0 && value.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0)
                return value;

            var result = new StringBuilder();
            result.Append('"');
            int backslashes = 0;
            foreach (char character in value)
            {
                if (character == '\\')
                {
                    backslashes++;
                    continue;
                }
                if (character == '"')
                {
                    result.Append('\\', backslashes * 2 + 1);
                    result.Append('"');
                    backslashes = 0;
                    continue;
                }
                result.Append('\\', backslashes);
                backslashes = 0;
                result.Append(character);
            }
            result.Append('\\', backslashes * 2);
            result.Append('"');
            return result.ToString();
        }

        private static StringBuilder BuildCommandLine(string command, string[] arguments)
        {
            var result = new StringBuilder(QuoteArgument(command));
            foreach (string argument in arguments ?? new string[0])
            {
                result.Append(' ');
                result.Append(QuoteArgument(argument));
            }
            return result;
        }

        private static void WaitForEmptyJob(IntPtr job, int timeoutMs)
        {
            var timer = Stopwatch.StartNew();
            while (timer.ElapsedMilliseconds < Math.Max(250, timeoutMs))
            {
                JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
                if (!QueryInformationJobObject(
                    job,
                    1,
                    out accounting,
                    (uint)Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)),
                    IntPtr.Zero))
                    ThrowLastError("QueryInformationJobObject");
                if (accounting.ActiveProcesses == 0) return;
                Thread.Sleep(10);
            }
            throw new TimeoutException("Windows Job Object did not drain before the stop deadline");
        }

        public static int Run(
            string command,
            string[] arguments,
            bool windowsHide,
            int stopWaitMs,
            int activeProcessLimit,
            ulong jobMemoryLimitBytes)
        {
            if (String.IsNullOrWhiteSpace(command))
                throw new ArgumentException("The supervised command is empty", "command");
            if (activeProcessLimit < 1)
                throw new ArgumentOutOfRangeException("activeProcessLimit");
            if (jobMemoryLimitBytes < 1)
                throw new ArgumentOutOfRangeException("jobMemoryLimitBytes");

            IntPtr job = IntPtr.Zero;
            IntPtr nullInput = InvalidHandleValue;
            PROCESS_INFORMATION process = new PROCESS_INFORMATION();
            bool processCreated = false;
            try
            {
                job = CreateJobObject(IntPtr.Zero, null);
                if (job == IntPtr.Zero) ThrowLastError("CreateJobObjectW");

                var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                limits.BasicLimitInformation.LimitFlags =
                    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
                    JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
                    JOB_OBJECT_LIMIT_JOB_MEMORY;
                limits.BasicLimitInformation.ActiveProcessLimit = (uint)activeProcessLimit;
                limits.JobMemoryLimit = new UIntPtr(jobMemoryLimitBytes);
                if (!SetInformationJobObject(
                    job,
                    9,
                    ref limits,
                    (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
                    ThrowLastError("SetInformationJobObject");

                var inheritable = new SECURITY_ATTRIBUTES
                {
                    nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)),
                    lpSecurityDescriptor = IntPtr.Zero,
                    bInheritHandle = true
                };
                nullInput = CreateFile(
                    "NUL",
                    GENERIC_READ,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    ref inheritable,
                    OPEN_EXISTING,
                    0,
                    IntPtr.Zero);
                if (nullInput == InvalidHandleValue) ThrowLastError("CreateFileW(NUL)");

                IntPtr standardOutput = GetStdHandle(STD_OUTPUT_HANDLE);
                IntPtr standardError = GetStdHandle(STD_ERROR_HANDLE);
                if (standardOutput == IntPtr.Zero || standardOutput == InvalidHandleValue ||
                    standardError == IntPtr.Zero || standardError == InvalidHandleValue)
                    throw new InvalidOperationException("The Windows Job runner requires redirected stdout and stderr handles");
                if (!SetHandleInformation(standardOutput, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) ||
                    !SetHandleInformation(standardError, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT))
                    ThrowLastError("SetHandleInformation");

                var startup = new STARTUPINFO
                {
                    cb = Marshal.SizeOf(typeof(STARTUPINFO)),
                    dwFlags = STARTF_USESTDHANDLES,
                    hStdInput = nullInput,
                    hStdOutput = standardOutput,
                    hStdError = standardError
                };
                uint flags = CREATE_SUSPENDED | (windowsHide ? CREATE_NO_WINDOW : 0);
                var commandLine = BuildCommandLine(command, arguments);
                if (!CreateProcess(
                    null,
                    commandLine,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    true,
                    flags,
                    IntPtr.Zero,
                    Environment.CurrentDirectory,
                    ref startup,
                    out process))
                    ThrowLastError("CreateProcessW");
                processCreated = true;

                if (!AssignProcessToJobObject(job, process.hProcess))
                {
                    TerminateProcess(process.hProcess, 125);
                    ThrowLastError("AssignProcessToJobObject");
                }

                var stopRequested = new ManualResetEventSlim(false);
                var controlThread = new Thread(() =>
                {
                    try
                    {
                        string line = Console.In.ReadLine();
                        if (line == null || String.Equals(line.Trim(), "STOP", StringComparison.Ordinal))
                            stopRequested.Set();
                    }
                    catch
                    {
                        stopRequested.Set();
                    }
                });
                controlThread.IsBackground = true;
                controlThread.Name = "AI-Factory Job Object control";
                controlThread.Start();

                Console.Error.WriteLine("__AI_FACTORY_WINDOWS_JOB_READY__:" + process.dwProcessId);
                Console.Error.Flush();
                if (ResumeThread(process.hThread) == UInt32.MaxValue)
                {
                    TerminateJobObject(job, 126);
                    ThrowLastError("ResumeThread");
                }

                bool cancelled = false;
                while (true)
                {
                    if (stopRequested.IsSet)
                    {
                        cancelled = true;
                        if (!TerminateJobObject(job, 130)) ThrowLastError("TerminateJobObject");
                        break;
                    }
                    uint wait = WaitForSingleObject(process.hProcess, 25);
                    if (wait == WAIT_OBJECT_0) break;
                    if (wait != WAIT_TIMEOUT) ThrowLastError("WaitForSingleObject");
                }

                uint exitCode;
                if (!GetExitCodeProcess(process.hProcess, out exitCode))
                    ThrowLastError("GetExitCodeProcess");
                if (!cancelled && !TerminateJobObject(job, exitCode))
                    ThrowLastError("TerminateJobObject(descendant cleanup)");
                WaitForEmptyJob(job, stopWaitMs);
                return cancelled ? 130 : unchecked((int)exitCode);
            }
            finally
            {
                if (processCreated && process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
                if (processCreated && process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
                if (nullInput != InvalidHandleValue && nullInput != IntPtr.Zero) CloseHandle(nullInput);
                if (job != IntPtr.Zero) CloseHandle(job);
            }
        }
    }
}
'@

try {
  Add-Type -TypeDefinition $source -Language CSharp
  $specLine = [Console]::In.ReadLine()
  if ([string]::IsNullOrWhiteSpace($specLine)) { throw 'Missing Windows Job Object command specification' }
  $spec = ConvertFrom-Json -InputObject $specLine
  [string[]]$arguments = @()
  if ($null -ne $spec.arguments) { [string[]]$arguments = @($spec.arguments | ForEach-Object { [string]$_ }) }
  $result = [AiFactory.NativeBoundary.WindowsJobRunner]::Run(
    [string]$spec.command,
    $arguments,
    [bool]$spec.windowsHide,
    [int]$spec.stopWaitMs,
    [int]$spec.activeProcessLimit,
    [uint64]$spec.jobMemoryLimitBytes)
  exit $result
} catch {
  [Console]::Error.WriteLine('AI_FACTORY_WINDOWS_JOB_ERROR: ' + $_.Exception.Message)
  exit 111
}
`

const WINDOWS_PRIVATE_FILE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$source = @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;
using System.Text;

namespace AiFactory.NativeBoundary
{
    public static class PrivatePromptFile
    {
        private const uint GENERIC_WRITE = 0x40000000;
        private const uint CREATE_NEW = 1;
        private const uint FILE_ATTRIBUTE_TEMPORARY = 0x00000100;
        private const uint FILE_ATTRIBUTE_NOT_CONTENT_INDEXED = 0x00002000;
        private static readonly IntPtr InvalidHandleValue = new IntPtr(-1);

        [StructLayout(LayoutKind.Sequential)]
        private struct SECURITY_ATTRIBUTES
        {
            public int nLength;
            public IntPtr lpSecurityDescriptor;
            [MarshalAs(UnmanagedType.Bool)] public bool bInheritHandle;
        }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(
            string stringSecurityDescriptor,
            uint stringSDRevision,
            out IntPtr securityDescriptor,
            out uint securityDescriptorSize);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateFile(
            string fileName,
            uint desiredAccess,
            uint shareMode,
            ref SECURITY_ATTRIBUTES securityAttributes,
            uint creationDisposition,
            uint flagsAndAttributes,
            IntPtr templateFile);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DeleteFile(string fileName);

        [DllImport("kernel32.dll")]
        private static extern IntPtr LocalFree(IntPtr memory);

        public static void Create(string path, string content)
        {
            string sid = WindowsIdentity.GetCurrent().User.Value;
            // Protected DACL: the invoking Windows identity is the only principal granted access.
            string sddl = "D:P(A;;FA;;;" + sid + ")";
            IntPtr descriptor = IntPtr.Zero;
            IntPtr file = InvalidHandleValue;
            bool created = false;
            try
            {
                uint descriptorSize;
                if (!ConvertStringSecurityDescriptorToSecurityDescriptor(sddl, 1, out descriptor, out descriptorSize))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "ConvertStringSecurityDescriptorToSecurityDescriptorW failed");
                var attributes = new SECURITY_ATTRIBUTES
                {
                    nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)),
                    lpSecurityDescriptor = descriptor,
                    bInheritHandle = false
                };
                file = CreateFile(
                    path,
                    GENERIC_WRITE,
                    0,
                    ref attributes,
                    CREATE_NEW,
                    FILE_ATTRIBUTE_TEMPORARY | FILE_ATTRIBUTE_NOT_CONTENT_INDEXED,
                    IntPtr.Zero);
                if (file == InvalidHandleValue)
                {
                    int error = Marshal.GetLastWin32Error();
                    if (error == 80 || error == 183)
                        throw new IOException("EEXIST: private prompt path already exists");
                    throw new Win32Exception(error, "CreateFileW(CREATE_NEW, private DACL) failed");
                }
                created = true;
                using (var safeHandle = new SafeFileHandle(file, true))
                using (var stream = new FileStream(safeHandle, FileAccess.Write))
                using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
                {
                    file = IntPtr.Zero;
                    writer.Write(content ?? String.Empty);
                }
            }
            catch
            {
                if (created) DeleteFile(path);
                throw;
            }
            finally
            {
                if (file != IntPtr.Zero && file != InvalidHandleValue)
                    new SafeFileHandle(file, true).Dispose();
                if (descriptor != IntPtr.Zero) LocalFree(descriptor);
            }
        }
    }
}
'@

try {
  Add-Type -TypeDefinition $source -Language CSharp
  $path = [Environment]::GetEnvironmentVariable('AI_FACTORY_PRIVATE_PROMPT_PATH', 'Process')
  if ([string]::IsNullOrWhiteSpace($path)) { throw 'Missing private prompt path' }
  $content = [Console]::In.ReadToEnd()
  [AiFactory.NativeBoundary.PrivatePromptFile]::Create($path, $content)
  exit 0
} catch {
  [Console]::Error.WriteLine('AI_FACTORY_PRIVATE_PROMPT_ERROR: ' + $_.Exception.Message)
  exit 112
}
`

export function getWindowsJobRunnerInvocation(
  command: string,
  args: readonly string[],
  windowsHide: boolean,
  stopWaitMs: number,
  activeProcessLimit: number,
  jobMemoryLimitBytes: number
): {
  command: string
  args: string[]
  specification: string
  runnerScript: string
} {
  return {
    command: 'powershell.exe',
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      "$runner = [Environment]::GetEnvironmentVariable('AI_FACTORY_WINDOWS_JOB_RUNNER', 'Process'); Remove-Item Env:AI_FACTORY_WINDOWS_JOB_RUNNER -ErrorAction SilentlyContinue; & ([scriptblock]::Create($runner))"
    ],
    specification: JSON.stringify({
      command,
      arguments: [...args],
      windowsHide,
      stopWaitMs,
      activeProcessLimit,
      jobMemoryLimitBytes
    }),
    runnerScript: WINDOWS_JOB_RUNNER_SCRIPT
  }
}

/** Creates a prompt with a protected DACL in the same native CreateFileW operation. */
export function writePrivateWindowsTextFile(
  file: string,
  content: string
): void {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      "$creator = [Environment]::GetEnvironmentVariable('AI_FACTORY_WINDOWS_PRIVATE_FILE', 'Process'); Remove-Item Env:AI_FACTORY_WINDOWS_PRIVATE_FILE -ErrorAction SilentlyContinue; & ([scriptblock]::Create($creator))"
    ],
    {
      input: content,
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...buildScrubbedChildEnvironment(),
        AI_FACTORY_PRIVATE_PROMPT_PATH: file,
        AI_FACTORY_WINDOWS_PRIVATE_FILE: WINDOWS_PRIVATE_FILE_SCRIPT
      },
      maxBuffer: 1024 * 1024
    }
  )

  if (!result.error && result.status === 0) return
  // Never unlink here: CREATE_NEW may have rejected an attacker/preexisting path owned by someone
  // else. The native helper itself removes only a file it successfully created and then failed to
  // populate; an abruptly killed helper can leave a protected, randomly named file for the sweeper.
  const detail =
    result.error?.message ||
    result.stderr.trim() ||
    `exit ${String(result.status)}`
  throw new Error(
    `Failed to create a Windows prompt with a private DACL: ${detail}`
  )
}
