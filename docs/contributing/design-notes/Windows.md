# Windows

> [!NOTE]
> **Status: implemented.** The server runs on Windows as well as on macOS and
> Linux, and the whole suite must pass on `windows-latest`. The console, the
> launchd service and LAN sharing stay POSIX-only, as [Goal and scope](#goal-and-scope)
> says.

## Contents

- [Goal and scope](#goal-and-scope)
- [What works on Windows](#what-works-on-windows)
- [The host_os package](#the-host_os-package)
- [Decisions](#decisions)
- [Starting and stopping a Job](#starting-and-stopping-a-job)
- [Failures and boundaries](#failures-and-boundaries)
- [Testing](#testing)
- [Delivery](#delivery)

## Goal and scope

The server, its plugin host, its Jobs, downloads, playback and the data folder
run on Windows 10 and later (nested Job Objects need Windows 8 or later), on
CPython 3.13 and later, and a Windows CI job proves it. Windows is a supported
platform for the server. The desktop app that starts and stops it is a separate
component; this note gives it the one thing it needs from the server, a way to
stop it gracefully.

Out of scope on Windows: the management console's socket and its commands, the
launchd service, the LAN sharing pilot, and the Mode's network probe (it already
reads nothing off macOS). On Windows, `server run` serves HTTP only, and a
console command says the console is unavailable on this system.

## What works on Windows

- [x] Every module of the core, the plugin host and the Job programs imports.
- [x] `medleyplay server run` starts, serves the player over HTTP, and refuses a
      second server on the same data folder.
- [x] A parent process stops the server gracefully by closing its standard input.
- [x] The data folder defaults to `%LOCALAPPDATA%\medleyplay\data`, beside the
      runtime folder `%LOCALAPPDATA%\medleyplay\run`.
- [x] A data folder created elsewhere is readable by its owner alone.
- [x] Secrets, including linked-account logins longer than one credential holds,
      are kept in the Windows Credential Manager.
- [x] The plugin host and each Job run in a child process with no console of its
      own. Killing one ends every process it started, and a server that dies
      takes its children with it.
- [x] A Job's lock tells a restarted server whether the Job is still running.
- [x] Files that another process may be reading can still be replaced, renamed
      and deleted.
- [x] Downloads publish durably, playback streams, covers and thumbnails are
      written.
- [x] Joined album downloads keep their size limit.
- [ ] The full test suite runs on `windows-latest`; tests of a POSIX-only
      feature are marked and skipped there.

## The host_os package

Every platform difference lives in `medleyplay.host_os`, beside
`local_runtime`, outside the layers. The server, the plugin host and the Job
programs may import it; it imports nothing else of medleyplay, and a test of the
import graph says so. It uses the standard library, and `ctypes` for
the Windows calls the standard library lacks. Each module picks a `_posix` or a
`_windows` implementation once, at import.

| Module | Gives | POSIX | Windows |
| --- | --- | --- | --- |
| `files` | `OPEN_NOFOLLOW`, `OPEN_NONBLOCK`, `OPEN_BINARY`; `open_read(path)`; `read_at(fd, size, offset)`; `sync_file(fd)`; `sync_folder(path)`; `replace(source, target)` and `remove(path)`; `open_folder(path)` giving a `Folder` that lists, describes, opens, links and removes its files, opens the folders in it and syncs | the real flags; `os.open` refusing a link; `os.pread`; `fsync` of the descriptor; `os.replace`, `os.unlink`; a folder pinned by a descriptor, each entry reached through it | flags that don't exist are `0`, and `OPEN_BINARY` is `O_BINARY`; `CreateFileW` sharing read, write and delete, as a CRT descriptor in binary mode; seek and read; the same file reopened for writing with `ReOpenFile`, then `FlushFileBuffers`; nothing for a folder; a POSIX-semantics rename by handle to replace; a retry for up to a second while the file is busy, then `FileBusyError`; a folder reached by its path |
| `locks` | `lock(fd, shared=False, wait=False)` raising `LockBusyError`; `unlock(fd)`; `is_locked(path)` | `fcntl.flock` | `LockFileEx` and `UnlockFileEx`, shared or exclusive |
| `processes` | `NEW_SESSION` and `CREATION_FLAGS` for `Popen`; `ChildTree(process)` with `kill()` and `close()`; `HANDS_DOWN_DESCRIPTORS`; `end_stale(pid, still_running)`; `end_own_tree()` | a new session; `os.killpg`; descriptors handed down | `CREATE_NEW_PROCESS_GROUP` and `CREATE_NO_WINDOW`; a Job Object per child with kill-on-close; `TerminateJobObject`; a stale child waited for, never killed by id |
| `memory` | `peak_memory()` in bytes | `resource.getrusage` | `GetProcessMemoryInfo` peak pagefile usage |
| `limits` | `file_size_limit(max_bytes)` raising `FileTooLargeError`; `ENFORCES_FILE_SIZE` | `RLIMIT_FSIZE`, with `SIGXFSZ` ignored | no limit; the caller checks the size |
| `locations` | `user_home()`, `canonical_folder(path)`, `spelling_key(path)`, `runtime_root()`, `runtime_prefix()`, `names_a_stream(path)` | the account's home from `pwd`; the stored spelling on a Mac; a key folding case and normalization on a Mac; `/tmp` and `medleyplay-<uid>-`; never | the profile; `resolve`; a key folding case; `%LOCALAPPDATA%\medleyplay\run` and `medleyplay-`; a `:` after the drive |
| `privacy` | `owned_privately(stat)`; `make_private_folder(path)`; `PRIVATE_SOCKETS`, which turns the console on | owner and mode checks; mode `0700`; true | true, as the profile is private; for a new or empty folder, a protected access list for the account, the system and administrators set with `icacls`, a new folder removed again if that fails; false |

Ruff's banned-API rule forbids `fcntl`, `resource`, `pwd`, `os.pread`, the
`os.O_NOFOLLOW` family, `os.killpg`, `os.getuid`, `os.link` and `os.replace` outside
`host_os`, so a caller can't bypass it. `Path.replace` and `Path.unlink` can't be
banned this way; a file the server may be reading elsewhere is replaced and
removed through `host_os.files`.

## Decisions

1. **No new dependency.** `filelock` has no shared lock (the data folder's
   `data.lock` takes one). `psutil`'s tree kill misses a grandchild whose parent
   already exited, which a Job Object or a process group catches. `LockFileEx`,
   Job Objects and `CreateFileW` through `ctypes` cover what's needed.
2. **A graceful stop through standard input.** `server run --stop-on-stdin-close`
   stops the server the way Ctrl+C does, finishing its Jobs without counting an
   interruption, once its standard input reaches end of file. A parent that quits
   or crashes closes the pipe too. A server with no standard input at all refuses
   the option, and input already at its end stops the server at once. This is how the desktop app stops the server
   on every system; there is no extra endpoint to protect.
3. **Children without a console.** A child shares no console with the server, so
   Ctrl+C reaches the server alone, which then stops its children in order. A
   server started without a window opens none for its children or for ffmpeg.
4. **One Job Object per child.** Every process the child starts joins it, so
   killing the child ends a downloader too. When the server dies, Windows closes
   its handles and ends every child. Nested Job Objects let the server itself run
   inside the desktop app's or a CI runner's.
5. **A Job takes its own lock on Windows.** On POSIX the server locks the Job's
   lock file and hands the locked descriptor to the child. On Windows a lock
   taken with `LockFileEx` belongs to the process that took it, so the child
   locks the file itself as soon as it reads its start. See
   [Starting and stopping a Job](#starting-and-stopping-a-job) for why that order
   leaves no gap.
6. **Files open shared.** The C runtime opens files without delete sharing, so on
   Windows a file being read can't be renamed or deleted. `host_os.files` opens
   every file the server reads with read, write and delete sharing, and replaces a
   file with a POSIX-semantics rename, so a reader keeps the old file;
   `os.replace` refuses a target that is open at all. Covers and thumbnails are
   read whole before they are sent, so a slow client holds no file. Antivirus and
   the search indexer still hold files briefly, so replacing or removing one is
   retried for up to a second; a sweep doesn't wait, and leaves a busy file for
   its next run.
7. **Syncing really syncs.** A download is written by yt-dlp or a plugin, not by
   the server, so the server syncs it before the database commit. On Windows,
   `sync_file` reopens the descriptor's own file for writing and calls
   `FlushFileBuffers`, which flushes the file, not just that handle; a descriptor
   open only for reading can't be flushed.
8. **Publishing without directory descriptors.** Windows has no `dir_fd`. A staged
   download is checked through its open file, linked to its final name by path
   (NTFS has hard links), and compared with `os.path.samestat`. The sweeps list
   and remove files by path. Folders can't be synced; the database commit still
   comes last.
9. **Links aren't refused on Windows.** Without `O_NOFOLLOW`, a symbolic link or
   junction inside the data folder is followed. Only its owner can create one
   there, so this is accepted.
10. **The data folder is local and private.** `%LOCALAPPDATA%` is never synced by
    OneDrive, which may redirect `Music`, and SQLite needs a local disk. The data
    sits in `medleyplay\data` beside the runtime folder `medleyplay\run`, so copying
    or moving the data never carries a server's open lock files. A data
    folder created anywhere gets a protected access list for its owner, the
    system and administrators, so a folder on another drive doesn't inherit
    "Authenticated Users".
11. **Long secrets are split.** The Credential Manager keeps about 1,280
    characters in one credential, and a linked-account login can be far longer.
    On Windows the secrets store splits a value longer than 2,400 bytes of UTF-16
    into parts under a generation of its own, `name#<gen>#1`, `name#<gen>#2` and so
    on, and only then points `name` at them with their count and joined length; a
    replacement cut short leaves the old value whole, and a missing part reads as
    no secret rather than a shorter one. It uses the
    WinVault backend by name, as macOS names the Keychain.
12. **The joined album limit on Windows.** POSIX keeps `RLIMIT_FSIZE`. On Windows
    ffmpeg runs with `-fs` at the limit, which stops it a few hundred kilobytes
    past it, so the disk never fills. A result within a second of audio of the
    limit, or past it, is a failure rather than a truncated album. Each part a
    joined album downloads carries the bytes left as `DownloadPart.max_bytes`; the
    downloader stops once its file passes them, even when the site sends no
    length, on every system.
13. **Windows paths.** A library path holding `:` is refused, since it would
    name an alternate data stream. Instance keys fold case on Windows, as on a
    Mac. Paths over 260 characters need Windows' long-path setting; the desktop
    app's Python declares long-path awareness.

## Starting and stopping a Job

The server puts the child in its Job Object before it writes the start, and the
child locks its file as soon as it reads the start, before it runs anything. A
Job starts nothing until then, so nothing escapes the Job Object and no Job runs
unlocked. The start names the working folder, so no extra message is needed.

```mermaid
sequenceDiagram
    participant S as Server
    participant J as Job process
    S->>J: start (no console, own process group)
    S->>S: assign to a new Job Object
    S->>J: JobStart
    J->>J: lock its lock file
    J->>J: run, starting any downloader
    S->>S: on kill, TerminateJobObject
```

The lock only answers a restarted server's question "is this Job still running?",
and only one server runs on a data folder, so the moment between the child
starting and locking is never seen.

On recovery a server can't kill a stale Job by its process id on Windows, since
the id may have been reused. It waits up to a few seconds for the lock to be
released by the ending process instead. A Job whose server closes the pipe
simply exits; its Job Object ends anything it started.

## Failures and boundaries

| Case | Behavior |
| --- | --- |
| A second server on the same data folder | Refused at once, as on POSIX |
| The desktop app quits | It closes the server's standard input; the server stops gracefully |
| A Job killed while it runs | Its Job Object ends it and every process it started |
| The server killed from the Task Manager | Windows ends every child; on restart the locks are released within seconds and the Jobs are recovered |
| A file replaced while a stream reads it | The stream keeps the old contents; the new file takes the name |
| A file held by antivirus | Retried for up to a second, then the error is reported |
| The Job's login copy can't be deleted | Retried; if it remains, the failure is logged by path |
| A console command, or `server run --console`, on Windows | Says the console is unavailable on this system |
| A secret longer than the Credential Manager's credential | Split across credentials and joined back |
| A library path with `:` on Windows | Refused as an invalid path |

## Testing

- **Unit tests** cover each `host_os` module on every platform; tests of a
  Windows branch run only on Windows (`@pytest.mark.windows_only`).
- **POSIX-only features** (the console socket, the launchd service, LAN sharing,
  `chmod(0)` unreadable files, FIFOs, symlinks the test creates) are marked
  `@pytest.mark.posix_only`. `tests/conftest.py` skips each mark on the other
  platform, and `--strict-markers` keeps the names honest.
- **CI** runs the whole suite on `windows-latest`, with FFmpeg installed, and
  must pass; a `mypy --platform win32` step type-checks the Windows branches on
  Linux. The job keeps the suite's log and summarizes its results.
- **Coverage** stays enforced on Linux, which omits the `_windows` modules; the
  Windows job runs their tests without measuring them.

## Delivery

Each step is one pull request that keeps macOS and Linux green.

1. **Importable.** `host_os.files` flags and `read_at`, `locks`, `memory`,
   `limits`, and the home and spelling parts of `locations`; the banned-API rule
   and the import-linter contract; a Windows job that requires every module to
   import and the `host_os` tests to pass, and runs the rest of the suite as a
   report.
2. **Starting and stopping.** `host_os.processes`; the runtime folder and
   `owned_privately`; the default data folder; the console off on Windows;
   `--stop-on-stdin-close`; the Job lock order; a Windows start-and-stop smoke
   test that the Windows job requires.
3. **Files.** Shared opens, syncing, publishing, the sweeps, and replacing and
   removing; the publishing tests join the required Windows tests, and the
   whole-suite report lists each result and keeps its log.
4. **Secrets and paths.** The joined album limit, private data folders
   (`make_private_folder`), split secrets, and the `:` check.
5. **The whole suite.** Markers for POSIX-only tests, the known-failure list
   empty, the Windows job required, and the related notes updated
   ([Jobs](Jobs.md), [Architecture](Architecture.md)).
