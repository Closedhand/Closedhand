import AppKit

/// Double-clicked in the download's window, Closedhand adds itself to
/// Applications: it copies itself there, quits, and the copy opens. Once
/// Closedhand runs from Applications the download's disk image is ejected, so
/// its window and the disk on the desktop go away by themselves (also after a
/// drag to Applications). hdiutil lists the mounted images by file without
/// opening them, and the downloaded .dmg stays in Downloads, since reading
/// either would make macOS ask the person's permission first.
enum Installer {
    /// True when this launch is from the download's disk image: Closedhand is
    /// adding itself to Applications, and nothing else starts here.
    static func addToApplications() -> Bool {
        let here = realPath(Bundle.main.bundleURL)
        guard downloadMounts().contains(where: { here.hasPrefix($0 + "/") }) else { return false }
        StartingWindow.shared.adding = true
        StartingWindow.shared.show()
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let copy = try copyIntoApplications()
                // Once this launch has gone, the copy opens; its launch ejects
                // the disk image. Paths go in as arguments, never into the script.
                let sh = Process()
                sh.executableURL = URL(fileURLWithPath: "/bin/sh")
                sh.arguments = ["-c", "while /bin/kill -0 \"$1\" 2>/dev/null; do /bin/sleep 0.2; done; /usr/bin/open \"$2\"",
                                "sh", String(getpid()), copy.path]
                try sh.run()
                DispatchQueue.main.async { exit(0) }
            } catch {
                DispatchQueue.main.async { StartingWindow.shared.addFailed = error.localizedDescription }
            }
        }
        return true
    }

    /// Applications, or the person's own Applications folder when they may
    /// not write to the Mac's. A Closedhand already there is quit first (it
    /// stops its stack cleanly) and goes to the Trash, so nothing is lost.
    private static func copyIntoApplications() throws -> URL {
        let fm = FileManager.default
        var folder = URL(fileURLWithPath: "/Applications", isDirectory: true)
        if !fm.isWritableFile(atPath: folder.path) {
            folder = fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true)
            try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        let copy = folder.appendingPathComponent(Bundle.main.bundleURL.lastPathComponent, isDirectory: true)
        if fm.fileExists(atPath: copy.path) {
            quit(at: copy)
            try fm.trashItem(at: copy, resultingItemURL: nil)
        }
        do {
            try fm.copyItem(at: Bundle.main.bundleURL, to: copy)
        } catch {
            try? fm.removeItem(at: copy)
            throw error
        }
        // The person said yes to opening this download a moment ago; without
        // this, macOS would ask again about the copy.
        let xattr = Process()
        xattr.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
        xattr.arguments = ["-dr", "com.apple.quarantine", copy.path]
        try? xattr.run()
        xattr.waitUntilExit()
        return copy
    }

    private static func quit(at app: URL) {
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "")
            .filter { $0.bundleURL?.standardizedFileURL.path == app.standardizedFileURL.path }
        running.forEach { $0.terminate() }
        let deadline = Date().addingTimeInterval(60)
        while running.contains(where: { kill($0.processIdentifier, 0) == 0 }) && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.25)
        }
    }

    /// Where the app really is: macOS may run a downloaded app from a hidden
    /// stand-in path (App Translocation), and Security.framework says where
    /// the original is.
    private static func realPath(_ url: URL) -> String {
        typealias Original = @convention(c) (CFURL, UnsafeMutablePointer<Unmanaged<CFError>?>?) -> Unmanaged<CFURL>?
        if let security = dlopen("/System/Library/Frameworks/Security.framework/Security", RTLD_NOW),
           let symbol = dlsym(security, "SecTranslocateCreateOriginalPathForURL"),
           let original = unsafeBitCast(symbol, to: Original.self)(url as CFURL, nil)?.takeRetainedValue() {
            return (original as URL).path
        }
        return url.path
    }

    static func ejectDiskImage() {
        let here = Bundle.main.bundlePath
        guard here.hasPrefix("/Applications/") || here.hasPrefix(NSHomeDirectory() + "/Applications/") else { return }
        DispatchQueue.global(qos: .utility).async {
            for mount in downloadMounts() {
                try? NSWorkspace.shared.unmountAndEjectDevice(at: URL(fileURLWithPath: mount))
            }
        }
    }

    /// Where the download's disk images are mounted.
    private static func downloadMounts() -> [String] {
        let hdiutil = Process(), out = Pipe()
        hdiutil.executableURL = URL(fileURLWithPath: "/usr/bin/hdiutil")
        hdiutil.arguments = ["info", "-plist"]
        hdiutil.standardOutput = out
        hdiutil.standardError = FileHandle.nullDevice
        guard (try? hdiutil.run()) != nil else { return [] }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        hdiutil.waitUntilExit()
        guard let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let images = info["images"] as? [[String: Any]] else { return [] }
        var mounts: [String] = []
        for image in images {
            // Closedhand-<version>-<arch>.dmg, as dmg.sh names it (a browser
            // may add " (1)" to a second download).
            // Its name as a string: a file URL would look on disk, in
            // Downloads, and macOS would ask the person about Downloads.
            guard let file = (image["image-path"] as? String).map({ ($0 as NSString).lastPathComponent }),
                  file.hasPrefix("Closedhand-"), file.hasSuffix(".dmg") else { continue }
            for entity in image["system-entities"] as? [[String: Any]] ?? [] {
                if let mount = entity["mount-point"] as? String { mounts.append(mount) }
            }
        }
        return mounts
    }
}
