using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

internal static class FileFingerprints
{
    sealed record Stamp(uint Volume, ulong FileId, long Size, long LastWrite, long Change);
    sealed record Entry(string Path, Stamp Identity, string Hash);
    static readonly ConcurrentDictionary<string, Entry> Memory = new(StringComparer.OrdinalIgnoreCase);
    static readonly ConcurrentDictionary<string, object> Locks = new(StringComparer.OrdinalIgnoreCase);
    static readonly object TraceLock = new();

    [StructLayout(LayoutKind.Sequential)]
    struct HandleInfo
    {
        public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
        public uint Volume, SizeHigh, SizeLow, Links, IdHigh, IdLow;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct BasicInfo
    {
        public long Creation, Access, Write, Change;
        public uint Attributes;
    }
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out HandleInfo information);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, out BasicInfo data, uint size);

    static Stamp? Identity(FileStream input)
    {
        if (!GetFileInformationByHandle(input.SafeFileHandle, out var info)
            || !GetFileInformationByHandleEx(input.SafeFileHandle, 0, out var basic, (uint)Marshal.SizeOf<BasicInfo>()))
            return null;
        ulong id = ((ulong)info.IdHigh << 32) | info.IdLow;
        if (id == 0 || basic.Change == 0 || info.Volume == 0) return null;
        return new(info.Volume, id, input.Length, basic.Write, basic.Change);
    }
    static void Trace(string path, string mode, long bytes)
    {
        if (Environment.GetEnvironmentVariable("GS_PROFILE_FINGERPRINT_TRACE") != "1") return;
        lock (TraceLock)
            File.AppendAllText(Path.Combine(UserPaths.Root,"fingerprints.jsonl"),
                JsonSerializer.Serialize(new { path, mode, bytes }) + Environment.NewLine);
    }
    internal static string Get(string path)
    {
        using var input = File.OpenRead(path);
        return Get(input);
    }
    internal static string Get(FileStream input)
    {
        string path = Path.GetFullPath(input.Name);
        lock (Locks.GetOrAdd(path, _ => new object()))
        {
            var stamp = Identity(input);
            // hashes of the files already read, stored next to the app
            string folder = UserPaths.Fingerprints;
            string identifier = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(path.ToUpperInvariant())));
            string cache = Path.Combine(folder, identifier + ".bin");
            if (stamp != null)
            {
                if (Memory.TryGetValue(path,out var recent) && recent.Identity == stamp)
                {
                    Trace(path,"memory",0);
                    return recent.Hash;
                }
                try
                {
                    if (File.Exists(cache) && new FileInfo(cache).Length <= 65536)
                    {
                        byte[] clear = ProtectedData.Unprotect(File.ReadAllBytes(cache), null, DataProtectionScope.CurrentUser);
                        var saved = JsonSerializer.Deserialize<Entry>(clear);
                        if (saved != null && saved.Identity == stamp && StringComparer.OrdinalIgnoreCase.Equals(saved.Path,path)
                            && saved.Hash.Length == 64 && saved.Hash.All(Uri.IsHexDigit))
                        {
                            Memory[path] = saved;Trace(path,"persisted",0);
                            return saved.Hash;
                        }
                    }
                }
                catch (Exception e) when (e is IOException or CryptographicException or JsonException or UnauthorizedAccessException)
                { /* Revalidate bytes when a disposable local entry cannot be used. */ }
            }
            input.Position = 0;
            string hash = Convert.ToHexString(SHA256.HashData(input)).ToLowerInvariant();
            input.Position = 0;
            if (stamp != null)
            {
                if (Identity(input) != stamp) throw new IOException("File changed while checking its identity.");
                var entry = new Entry(path,stamp,hash);
                Memory[path] = entry;
                string temp = cache + "." + Guid.NewGuid().ToString("N");
                try
                {
                    Directory.CreateDirectory(folder);
                    var sealedBytes = ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(entry),null,DataProtectionScope.CurrentUser);
                    File.WriteAllBytes(temp,sealedBytes);File.Move(temp,cache,true);
                }
                catch(Exception e) when(e is IOException or CryptographicException or UnauthorizedAccessException)
                { /* Unavailable persistence leaves a valid in-process fingerprint. */ }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            }
            Trace(path,"hashed",input.Length);
            return hash;
        }
    }
}
