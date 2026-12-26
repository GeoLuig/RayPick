using System.Text.Json;
internal static class UserPaths {
 // App profile (in %LOCALAPPDATA%, on C:): only settings and small projects (recovery, recent files, dialog folders).
 // The caches and the temporary files are elsewhere (below).
 internal static string Root => Environment.GetEnvironmentVariable("SWLAB_PROFILE_ROOT") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"SplatWorksLab055");
 // Caches next to the data. No cache and no temporary file on the system disk (C:), unless the app itself is on it.
 // - E57 cache: <E57 folder>\_gspicker_cache\ReferenceCache, if the folder is not an archive (cache_locations.json,
 //   readOnlyDataFolders), is not on the system disk, is writable and has the space; otherwise next to the app
 //   (<app>\cache\ReferenceCache); otherwise error with the reason.
 // - Search: E57 folder, declared folder (SWLAB_REFERENCE_CACHE_ROOT), next to the app, profile (read only:
 //   old caches), profiles of the old versions (read only).
 // - The cache is recognised by the SHA-256 of the E57 (name <hash>.json), not by the path: if the data folder is
 //   copied with its _gspicker_cache to another disk or PC, it stays valid.
 // Same rules in cache_locations.py (Python service: GS scenes and centers).
 internal static string AppBase => Path.GetFullPath(Path.Combine(AppContext.BaseDirectory,".."));
 // the "cache" folder next to the app if it is writable (always, with the app outside the system disk); otherwise
 // (app in a protected folder of the system disk) the cache folder of the app in %LOCALAPPDATA%.
 internal static string UserCacheBase => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"RayPick","cache");
 static string? appCacheBase;
 internal static string AppCacheBase => appCacheBase ??= Probe(Path.Combine(AppBase,"cache"))?Path.Combine(AppBase,"cache"):UserCacheBase;
 // the app itself is on the system disk (for example a package copied to C:)
 internal static bool AppOnSystemDrive => OnSystemDrive(AppBase);
 internal static string AppCache => Path.Combine(AppCacheBase,"ReferenceCache");
 // folder of each host run (file-dialog.log, files uploaded from the browser) and file hashes: next to the app
 internal static string HostSessions => Path.Combine(AppCacheBase,"host_sessions");
 internal static string Fingerprints => Path.Combine(AppCacheBase,"Fingerprints");
 internal const long Reserve=2L*1024*1024*1024;
 static (string Folder,string[] ReadOnly)? policy;
 static (string Folder,string[] ReadOnly) Policy(){
  if(policy is {} p)return p;
  string folder="_gspicker_cache";var ro=new List<string>();
  try{
   using var doc=JsonDocument.Parse(File.ReadAllText(Path.Combine(AppBase,"cache_locations.json")));
   if(doc.RootElement.TryGetProperty("dataCacheFolder",out var f)&&f.GetString() is {Length:>0} s)folder=s;
   if(doc.RootElement.TryGetProperty("readOnlyDataFolders",out var list))foreach(var e in list.EnumerateArray())if(e.GetString() is {Length:>0} r)ro.Add(Norm(r));
  }catch(Exception e)when(e is IOException or JsonException or UnauthorizedAccessException){}
  policy=(folder,ro.ToArray());return policy.Value;
 }
 static string Norm(string p)=>Path.GetFullPath(p).TrimEnd('\\','/');
 internal static string SystemDrive=>(Environment.GetEnvironmentVariable("SystemDrive")??"C:").TrimEnd('\\','/').ToUpperInvariant();
 internal static bool OnSystemDrive(string folder){try{return (Path.GetPathRoot(Path.GetFullPath(folder))??"").TrimEnd('\\','/').ToUpperInvariant()==SystemDrive;}catch{return false;}}
 internal static bool Archive(string folder){
  string d=Norm(folder);
  foreach(string r in Policy().ReadOnly)if(d.Equals(r,StringComparison.OrdinalIgnoreCase)||d.StartsWith(r+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))return true;
  return false;
 }
 internal static string DataCache(string source)=>Path.Combine(Path.GetDirectoryName(Path.GetFullPath(source))!,Policy().Folder,"ReferenceCache");
 static string? Explicit(){string? e=Environment.GetEnvironmentVariable("SWLAB_REFERENCE_CACHE_ROOT");return string.IsNullOrWhiteSpace(e)?null:Path.GetFullPath(e);}
 // Folders to search for the cache of an E57, in order.
 internal static IEnumerable<string> ReferenceCaches(string? source){
  if(source!=null)yield return DataCache(source);
  if(Explicit() is {} e)yield return e;
  yield return AppCache;
  yield return Path.Combine(UserCacheBase,"ReferenceCache");
  yield return Path.Combine(Root,"ReferenceCache");
  if(Environment.GetEnvironmentVariable("SWLAB_PROFILE_ROOT")==null){foreach(string version in new[]{"SplatWorksLab054","SplatWorksLab053","SplatWorksLab052","SplatWorksLab051","SplatWorksLab050","SplatWorksLab040"})yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),version,"ReferenceCache");}
 }
 // A cache folder that can be written (to update a record): not in an archive; on the system disk only when the app
 // is on the system disk.
 internal static bool Writable(string folder)=>!Archive(folder)&&(!OnSystemDrive(folder)||AppOnSystemDrive);
 internal static long FreeBytes(string folder){
  try{return new DriveInfo(Path.GetPathRoot(Path.GetFullPath(folder))!).AvailableFreeSpace;}catch{return -1;}
 }
 static bool Probe(string folder){
  try{Directory.CreateDirectory(folder);string f=Path.Combine(folder,".probe-"+Guid.NewGuid().ToString("N"));File.WriteAllBytes(f,[]);File.Delete(f);return true;}
  catch(Exception e)when(e is IOException or UnauthorizedAccessException){return false;}
 }
 // Folder for the new cache of the E57 "source" (need bytes + 2 GB of reserve); null if there is none. "report" says
 // why the folder next to the data was not used, and the space of the folders tried.
 internal static string? ChooseCacheRoot(string? source,long need,out string report){
  // first outside the system disk; if there is nothing there and the app itself is on the system disk, the E57 folder,
  // the folder next to the app and the cache folder of the app in %LOCALAPPDATA% are tried on the system disk.
  var notes=new List<string>();var cands=new List<string>();var system=new List<string>();
  if(source!=null){
   string folder=Path.GetDirectoryName(Path.GetFullPath(source))!;
   if(Archive(folder))notes.Add("the data folder is a read-only archive (cache_locations.json)");
   else if(OnSystemDrive(folder)){notes.Add("the data folder is on the system drive "+SystemDrive);system.Add(DataCache(source));}
   else cands.Add(DataCache(source));
  }
  if(Explicit() is {} e)cands.Add(e);
  cands.Add(AppCache);
  bool Ok(string c){
   long free=FreeBytes(c);
   if(free<need+Reserve){notes.Add($"not enough free space in {c} ({GB(free)} free, {GB(need)} needed plus {GB(Reserve)} kept free)");return false;}
   if(!Probe(c)){notes.Add(c+" is not writable (no permission)");return false;}
   return true;
  }
  foreach(string c in cands.Distinct(StringComparer.OrdinalIgnoreCase)){
   if(OnSystemDrive(c)){notes.Add(c+" is on the system drive "+SystemDrive);system.Add(c);continue;}
   if(Ok(c)){report=string.Join("; ",notes);return c;}
  }
  if(AppOnSystemDrive){
   system.Add(Path.Combine(UserCacheBase,"ReferenceCache"));
   foreach(string c in system.Distinct(StringComparer.OrdinalIgnoreCase)){
    if(Archive(c))continue;
    if(Ok(c)){notes.Add("the app is on the system drive "+SystemDrive+": cache written there");report=string.Join("; ",notes);return c;}
   }
  }
  report=string.Join("; ",notes);return null;
 }
 // Place of a cache (for the messages of the interface).
 internal static string Where(string? cacheFile,string? source){
  if(string.IsNullOrEmpty(cacheFile))return "";
  string d=Norm(Path.GetDirectoryName(Path.GetFullPath(cacheFile))!);
  if(source!=null&&d.Equals(Norm(DataCache(source)),StringComparison.OrdinalIgnoreCase))return "next to the data ("+d+")";
  if(d.StartsWith(Norm(AppCacheBase),StringComparison.OrdinalIgnoreCase))return "next to the app ("+d+")";
  if(d.StartsWith(Norm(UserCacheBase),StringComparison.OrdinalIgnoreCase))return "in the user cache folder ("+d+")";
  if(d.StartsWith(Norm(Root),StringComparison.OrdinalIgnoreCase))return "in the old profile cache, read only ("+d+")";
  return "in "+d;
 }
 internal static string GB(long bytes)=>bytes<0?"?":(bytes/1073741824.0).ToString("0.0",System.Globalization.CultureInfo.InvariantCulture)+" GB";
}
