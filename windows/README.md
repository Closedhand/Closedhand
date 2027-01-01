# Closedhand for Windows

One small program, `Closedhand.exe`, sets Closedhand up on a PC, keeps it running by the clock, updates it and removes it. It is written in C# for the .NET Framework that is part of Windows 10 and 11, and built with the compiler that comes with it, so building it needs nothing but Windows:

```
powershell -File windows\build.ps1 -Version 1.2.3
```

## How it works

Closedhand runs in Docker's engine inside a small Linux of its own (Alpine, in WSL 2), from the same images as any Docker Closedhand. Docker Desktop is not needed, and that Linux sees none of the PC's drives or programs.

- `src/App.cs`: opened from Downloads, asks once, puts itself in `%LOCALAPPDATA%\Programs\Closedhand` and goes on from there. Also the way out: `--uninstall`, which Windows' list of apps runs.
- `src/Setup.cs`: what happens between Install and Closedhand answering. Each step looks at what is already there, so setup carries on after a restart or a lost connection. Where Windows has no WSL yet, the app runs itself as administrator (`--add-linux`) to add it: the one time Windows asks for permission.
- `src/Tray.cs`: the icon by the clock, the look every 20 seconds that starts Closedhand again if it stopped, and the daily update of the app and then of Closedhand, between replies.
- `src/Menu.cs`: the menu the icon opens, in the look of the Mac app's, with a switch for each thing Closedhand may use on the PC. All are off until the person turns them on.
- `src/Link.cs`: the switches, and the app's line to Closedhand (`/bridge` on the dashboard's port), over which Closedhand asks for things. Each side proves itself with a token made in Closedhand's Linux. `Files.cs`, `Shell.cs`, `Sight.cs`, `Apps.cs`, `Input.cs` and `Browser.cs` do what is asked, each under its switch. What Closedhand is told of a PC is in `lib/pc-words.js`.
- `src/StatusWindow.cs`: the one window. The fist is painted as far as setup has got.
- `src/Linux.cs`, `src/Pc.cs`: calls into Linux, none of which opens a window, and what is kept on the PC.
- `linux/`: the jobs done inside Linux. `engine.sh` runs Docker's engine and gives Windows back memory that Linux only holds files in.

Everything Closedhand keeps is in `%LOCALAPPDATA%\Closedhand`, with its log, `closedhand.log`. Removing Closedhand removes both folders. WSL stays, as other programs may use it.

## Testing

`test/run.ps1` installs Closedhand, stops it, replaces it and removes it, pressing the buttons a person would, and takes pictures on the way. Run it only on a PC without a Closedhand in use. `test/removed.ps1` checks what the app tells closedhand.com as it is removed, on any PC. `test/Screens.cs` draws every screen:

```
powershell -File windows\build.ps1 -Out Screens.exe -Main Screens -With windows\test\Screens.cs
Screens.exe <folder>
```

`test/Uses.cs` does everything the switches allow, for real, on the PC it runs on (files in a folder of its own, Notepad, Edge, Chrome, the mouse).

The icon and the painted fist are drawn by `python3 scripts/brand.py build-windows`.
