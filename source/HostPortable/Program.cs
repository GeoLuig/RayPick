using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using OpenCvSharp;
using RhinoHybridSurvey.StereoSnap;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Net.WebSockets;
using System.Buffers.Binary;

internal static class Program {
 static readonly JsonSerializerOptions Json=new(){IncludeFields=true,PropertyNamingPolicy=JsonNamingPolicy.CamelCase};
 static string root=AppContext.BaseDirectory, session="", origin="";
 static readonly ConcurrentDictionary<string,string> files=new();
 static readonly ReaderWriterLockSlim referenceLock=new();
 static readonly SemaphoreSlim referenceBuild=new(1,1);
 static readonly ConcurrentDictionary<string,ReferenceJob> referenceJobs=new();
 static int referenceEpoch;
 static Reference? reference;
 static Clouds.Info? referenceInfo;
 static DateTime lastSeen=DateTime.UtcNow;

 // start, errors and closing of the host in logs/host.log, with date and time (path given by launch.py)
 static readonly object runLogLock=new();
 internal static void RunLog(string text){
  string? file=Environment.GetEnvironmentVariable("RAYPICK_HOST_LOG");if(string.IsNullOrEmpty(file))return;
  try{lock(runLogLock){Directory.CreateDirectory(Path.GetDirectoryName(file)!);if(File.Exists(file)&&new FileInfo(file).Length>5_000_000)File.Move(file,Path.ChangeExtension(file,".old"),true);
   File.AppendAllText(file,DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss",System.Globalization.CultureInfo.InvariantCulture)+" "+text+Environment.NewLine);}}catch{}
 }
 static string? Argument(string[] args,string name){int i=System.Array.IndexOf(args,name);return i>=0&&i+1<args.Length?args[i+1]:null;}
 static readonly object dialogLogLock=new();
 static void DialogLog(string message){lock(dialogLogLock)File.AppendAllText(Path.Combine(session,"file-dialog.log"),DateTime.UtcNow.ToString("O")+" "+message+Environment.NewLine);}
 [STAThread] static void Main(string[] args){
  // The host declares per-monitor DPI awareness BEFORE creating any window; without it, Windows enlarges as an image
  // (blurred) the dialogs that open PLY, E57 and folders at 125% or 150% scale.
  // It concerns only the host windows: the app page is in the browser, which has its own DPI awareness.
  try{System.Windows.Forms.Application.SetHighDpiMode(System.Windows.Forms.HighDpiMode.PerMonitorV2);System.Windows.Forms.Application.EnableVisualStyles();}catch{}
  AppDomain.CurrentDomain.UnhandledException+=(_,e)=>RunLog("ERROR · not handled · "+e.ExceptionObject);
  TaskScheduler.UnobservedTaskException+=(_,e)=>{RunLog("ERROR · task · "+e.Exception);e.SetObserved();};
  try{Run(args).GetAwaiter().GetResult();}catch(Exception e){
   Environment.ExitCode=1;RunLog("ERROR · host stopped · "+e);
   var hint=e is HttpListenerException {NativeErrorCode:6}
      ? "The local HTTP service could not start. Launch the portable viewer from the interactive Windows desktop." : e.Message;
   File.WriteAllText(Path.Combine(root,"startup-error.txt"),JsonSerializer.Serialize(new {
     utc=DateTime.UtcNow,pid=Environment.ProcessId,windowsSession=Process.GetCurrentProcess().SessionId,
     prefix=origin.Length==0?null:origin+"/",runtime=RuntimeInformation.FrameworkDescription,
     nativeError=(e as HttpListenerException)?.NativeErrorCode,hresult=e.HResult,
     exception=e.ToString(),hint
   },new JsonSerializerOptions{WriteIndented=true}));
   if(!args.Contains("--serve-only"))System.Windows.Forms.MessageBox.Show(hint,"SuperSplat Metrology");
  }
 }
 static async Task Run(string[] args){
  // the folder of this run (file-dialog.log, files uploaded by the browser) is next to the app
  session=Path.Combine(UserPaths.HostSessions,Guid.NewGuid().ToString("N"));
  Directory.CreateDirectory(session);
  // The app does not reopen the last project by itself; the recovery copy as it was at the start is also kept in
  // recovery-previous.json, so that an autosave of the new session does not lose it (Scene > Resume last project),
  // and in RecoveryHistory\recovery-<date>.json (the last 20), so that two starts in a row do not lose an unsaved project
  // after a restart in the middle of the work (--restart) the copy made at the app start is left as it is
  if(!args.Contains("--restart"))try{string rec=Path.Combine(UserPaths.Root,"recovery-v2.json");if(File.Exists(rec)){File.Copy(rec,Path.Combine(UserPaths.Root,"recovery-previous.json"),true);
   string hist=Path.Combine(UserPaths.Root,"RecoveryHistory");Directory.CreateDirectory(hist);File.Copy(rec,Path.Combine(hist,"recovery-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+".json"),true);
   foreach(var old in new DirectoryInfo(hist).GetFiles("recovery-*.json").OrderByDescending(f=>f.Name).Skip(20))old.Delete();}}catch(Exception e)when(e is IOException or UnauthorizedAccessException){}
  // the port can be given by launch.py (--port): after a restart the open page finds the same address
  if(!int.TryParse(Argument(args,"--port"),out int port)){using var probe=new TcpListener(IPAddress.Loopback,0);probe.Start();port=((IPEndPoint)probe.LocalEndpoint).Port;probe.Stop();}
  origin="http://127.0.0.1:"+port;
  var catalogPath=Path.Combine(root,"datasets.json");
  // The catalog never stops the start. A null or missing field takes its default (empty string; an empty upAxis
  // = +Z in the page, with a message); an unreadable file gives an empty catalog with the reason for the page.
  // All entries stay, in the same order (the index is used by catalog-up and by the catalog T); an entry without a valid
  // path is not listed. Details in host-errors.log in the folder of this run.
  Catalog catalog;
  try{catalog=File.Exists(catalogPath)?(JsonSerializer.Deserialize<Catalog>(File.ReadAllText(catalogPath),Json)??new()):new();}
  catch(Exception e)when(e is JsonException or IOException or UnauthorizedAccessException or NotSupportedException or InvalidOperationException){
   catalog=new();catalogNotes.Add("The scene catalog (viewer/datasets.json) could not be read; no catalog scenes are listed. You can still open a scene with Open Dataset.");
   HostLog("catalog",e);
  }
  NormalizeCatalog(catalog);
  // Catalog entries and recent hints are resolved against their bytes only on demand.
  string recent=Path.Combine(UserPaths.Root,"recent-files.json");
  if(File.Exists(recent)){
   try{foreach(var entry in JsonSerializer.Deserialize<Dictionary<string,string>>(File.ReadAllText(recent))!)RegisterHint(entry.Key,entry.Value);}catch(JsonException){}
  }
  string recentFolder=Path.Combine(UserPaths.Root,"Recent");
  if(Directory.Exists(recentFolder))foreach(var record in Directory.EnumerateFiles(recentFolder,"*.json")){
   try{var entry=JsonSerializer.Deserialize<KeyValuePair<string,string>>(File.ReadAllText(record));RegisterHint(entry.Key,entry.Value);}catch(Exception e)when(e is IOException or JsonException){}
  }
  using var listener=new HttpListener();listener.Prefixes.Add(origin+"/");listener.Start();
  File.WriteAllText(Path.Combine(root,"runtime.json"),JsonSerializer.Serialize(new{url=origin,session,pid=Environment.ProcessId},Json));
  if(!args.Contains("--serve-only")){
   string browser=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"Google","Chrome","Application","chrome.exe");
   if(!File.Exists(browser))browser=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),"Microsoft","Edge","Application","msedge.exe");
   if(!File.Exists(browser))throw new FileNotFoundException("Microsoft Edge or Google Chrome is required.");
   string profile=Path.Combine(UserPaths.Root,"Browser");
   // keeps the browser process, so that its window owns the open dialogs (NativeDialogs.FindViewer)
   using(var started=Process.Start(new ProcessStartInfo(browser,"--no-first-run --disable-sync --no-default-browser-check --window-size=1440,1000 --user-data-dir=\""+profile+"\" --app=\""+origin+"\""){UseShellExecute=false}))NativeDialogs.BrowserProcess=started?.Id??0;
  }
  // The host must not close just because no requests arrive for 5 minutes: the browser can suspend an app
  // window that is covered or minimized (for example on battery): no requests, host
  // closed, and then no E57 distances, GC and AT failed, no autosave. So the timed exit applies only if
  // launch.py (--parent) is gone; while the app is open the host stays.
  Process? parent=null;bool owned=int.TryParse(Argument(args,"--parent"),out int parentId);
  if(owned)try{parent=Process.GetProcessById(parentId);_=parent.SafeHandle;}catch(ArgumentException){}
  bool ParentAlive(){try{return parent!=null&&!parent.HasExited;}catch(Exception e)when(e is InvalidOperationException or System.ComponentModel.Win32Exception){return false;}}
  RunLog("host "+(args.Contains("--restart")?"restarted":"started")+" · pid "+Environment.ProcessId+" · "+origin);
  using var timer=new System.Threading.Timer(_=>{
   if(Volatile.Read(ref NativeDialogs.Active)!=0||referenceBuild.CurrentCount==0||DateTime.UtcNow-lastSeen<=TimeSpan.FromMinutes(5)||(owned&&ParentAlive()))return;
   RunLog("host stopped · no request for 5 minutes and the app is closed");Environment.Exit(0);
  },null,60000,60000);
  while(listener.IsListening){
   HttpListenerContext ctx;
   try{ctx=await listener.GetContextAsync();}
   catch(HttpListenerException e)when(listener.IsListening){RunLog("ERROR · connection · "+e.Message);continue;}  // a broken connection does not stop the host
   _ = Dispatch(ctx,catalog);
  }
 }
 static async Task Dispatch(HttpListenerContext ctx,Catalog catalog){
  try{await Handle(ctx,catalog);}
  catch(Exception e){
   // No raw .NET error reaches the page. Program errors («Object reference not set…» and similar) become
   // a readable text; all details go to host-errors.log. The other messages are passed unchanged.
   string route=ctx.Request.Url?.AbsolutePath??"";
   var b=e.GetBaseException();
   string text=b is NullReferenceException or InvalidCastException or IndexOutOfRangeException or ArgumentNullException or NotImplementedException
     ? "Internal error of the local service ("+route+"). Details in "+HostLogPath+"."
     : b.Message;
   HostLog(route,e);if(b is not HttpListenerException)RunLog("ERROR · "+route+" · "+b.GetType().Name+": "+b.Message);
   try{ctx.Response.StatusCode=400;await Send(ctx,new{error=text});}catch(HttpListenerException){}
  }finally{try{ctx.Response.Close();}catch(Exception e)when(e is HttpListenerException or InvalidOperationException){}}
 }
 // notes on the catalog for the page, and error log of the host
 static readonly List<string> catalogNotes=[];
 static readonly object hostLogLock=new();
 static string HostLogPath=>Path.Combine(session.Length>0?session:UserPaths.HostSessions,"host-errors.log");
 internal static void HostLog(string where,Exception e){
  try{lock(hostLogLock){Directory.CreateDirectory(Path.GetDirectoryName(HostLogPath)!);File.AppendAllText(HostLogPath,DateTime.UtcNow.ToString("O")+" "+where+Environment.NewLine+e+Environment.NewLine+Environment.NewLine);}}catch{}
 }
 static void NormalizeCatalog(Catalog catalog){
  catalog.Scenes??=[];
  catalog.ReferenceCache??="";catalog.ReferenceSource??="";catalog.ReferenceSourceSHA256??="";catalog.ReferenceCacheSHA256??="";
  for(int i=0;i<catalog.Scenes.Count;i++){
   var entry=catalog.Scenes[i]??new Dataset();catalog.Scenes[i]=entry;
   entry.Id??="";entry.Name??="";entry.Reference??="";entry.UpAxis??="";entry.Path??="";
   if(entry.Path.Length==0){catalogNotes.Add("Catalog scene "+(i+1)+" has no file path and is not listed.");continue;}
   try{entry.Path=Path.GetFullPath(Path.Combine(root,entry.Path));}
   catch(Exception e)when(e is ArgumentException or NotSupportedException or PathTooLongException){catalogNotes.Add("Catalog scene "+(i+1)+" has an invalid file path and is not listed.");HostLog("catalog scene "+(i+1),e);entry.Path="";continue;}
   if(entry.Name.Length==0)entry.Name=Path.GetFileName(entry.Path);
   if(entry.Reference.Length>0)try{entry.Reference=Path.GetFullPath(Path.Combine(root,entry.Reference));}
    catch(Exception e)when(e is ArgumentException or NotSupportedException or PathTooLongException){catalogNotes.Add("Catalog scene "+(i+1)+": invalid reference path, ignored.");HostLog("catalog reference "+(i+1),e);entry.Reference="";}
  }
  try{if(catalog.ReferenceSource.Length>0)catalog.ReferenceSource=Path.GetFullPath(Path.Combine(root,catalog.ReferenceSource));}catch(Exception e)when(e is ArgumentException or NotSupportedException or PathTooLongException){HostLog("catalog referenceSource",e);catalog.ReferenceSource="";}
  try{if(catalog.ReferenceCache.Length>0)catalog.ReferenceCache=Path.GetFullPath(Path.Combine(root,catalog.ReferenceCache));}catch(Exception e)when(e is ArgumentException or NotSupportedException or PathTooLongException){HostLog("catalog referenceCache",e);catalog.ReferenceCache="";}
 }
 sealed class ReferenceJob {
  public string Phase="Waiting";
  public long Points;
  // total number of points (if known) and index/structure to build (first loading)
  public long Total;
  public bool FirstTime;
  public string Status="running";
  public string? Error;
  public object? Result;
  internal readonly CancellationTokenSource Cancel=new();
 }
 [DllImport("user32.dll")]static extern nint GetForegroundWindow();
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowText(nint window,StringBuilder text,int maximum);
 sealed class DialogOwner(nint handle):System.Windows.Forms.IWin32Window{public nint Handle=>handle;}
 // "catalog-reference:<i>" opens the E57 declared for scene i of datasets.json
 static string? CatalogReference(string id,Catalog catalog){
  const string prefix="catalog-reference:";
  if(!id.StartsWith(prefix,StringComparison.Ordinal)||!int.TryParse(id.AsSpan(prefix.Length),out int i)||i<0||i>=catalog.Scenes.Count)return null;
  var path=catalog.Scenes[i].Reference;
  if(path.Length==0||!File.Exists(path))throw new FileNotFoundException("The catalog scene has no reference cloud, or the file is missing.");
  return path;
 }
 static async Task<object> OpenReference(string id,Catalog catalog,CancellationToken token,Action<string,long,long>? progress=null){
  // if a previous job on the E57 is still finishing (for example canceled while building the index, which cannot
  // stop halfway), wait instead of failing with "already running"
  if(!await referenceBuild.WaitAsync(0,token)){progress?.Invoke("Waiting for the previous E57 operation to finish",0,0);await referenceBuild.WaitAsync(token);}
  int epoch=Volatile.Read(ref referenceEpoch);
  try{
   string? fromCatalog=CatalogReference(id,catalog);
   bool named=id=="monument-reference"||fromCatalog!=null;
   string source=id=="monument-reference"?catalog.ReferenceSource:fromCatalog??files.GetValueOrDefault(id)??throw new FileNotFoundException("Select a reference cloud first.");
   progress?.Invoke("Checking source and cache",0,0);
   string? KnownCoordinates(string hash)=>File.Exists(catalog.ReferenceCache)&&hash.Equals(catalog.ReferenceSourceSHA256,StringComparison.OrdinalIgnoreCase)&&MatchesHash(catalog.ReferenceCache,catalog.ReferenceCacheSHA256)?catalog.ReferenceCache:null;
   var next=await Task.Run(()=>Clouds.Open(source,KnownCoordinates,token,progress,named?null:id),token);
   if(token.IsCancellationRequested){next.Index.Dispose();token.ThrowIfCancellationRequested();}
   referenceLock.EnterWriteLock();
   try{if(epoch!=Volatile.Read(ref referenceEpoch)){next.Index.Dispose();throw new OperationCanceledException("Reference detached while loading.");}var previous=reference;reference=next.Index;referenceInfo=next.Metadata;previous?.Dispose();}
   finally{referenceLock.ExitWriteLock();}
   files[next.Metadata.SourceSHA256]=source;Remember(next.Metadata.SourceSHA256,source);
   // where the cache is (next to the data, next to the app) and why it is not next to the data, for the message
   return new{ready=true,loaded=next.Loaded,metadata=next.Metadata,cacheWhere=UserPaths.Where(next.Metadata.Cache,source),cacheNote=next.Note};
  }finally{referenceBuild.Release();}
 }
 sealed class Dataset {public string Id{get;set;}="";public string Name{get;set;}="";public string Path{get;set;}="";public string Reference{get;set;}="";/* vertical axis of the scene (display only) */public string UpAxis{get;set;}="";}
 static void RegisterHint(string? id,string? path){
  if(id is {Length:64} && id.All(Uri.IsHexDigit) && !string.IsNullOrWhiteSpace(path) && Path.IsPathFullyQualified(path)) files[id.ToLowerInvariant()]=path;
 }
 static string? ReferenceName(Dataset scene)=>scene.Reference.Length>0&&File.Exists(scene.Reference)?Path.GetFileName(scene.Reference):null;
 static void SaveCatalogUpAxis(string file,int index,string axis){
  // changes only the "upAxis" key of scene index in datasets.json; the rest of the file stays as it is
  // (one scene per line, CRLF line ends, characters outside ASCII not replaced). Written to a temporary file, then swapped.
  var top=System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(file))!.AsObject();
  var scenes=top["scenes"]!.AsArray();scenes[index]!.AsObject()["upAxis"]=axis;
  var o=new JsonSerializerOptions{Encoder=System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping};
  var sb=new StringBuilder("{\"scenes\":[\r\n");
  sb.Append(string.Join(",\r\n",scenes.Select(n=>" "+n!.ToJsonString(o)))).Append(']');
  foreach(var kv in top){if(kv.Key=="scenes")continue;sb.Append(",\r\n ").Append(JsonSerializer.Serialize(kv.Key,o)).Append(':').Append(kv.Value?.ToJsonString(o)??"null");}
  sb.Append("}\r\n");
  var tmp=file+".tmp";File.WriteAllText(tmp,sb.ToString(),new UTF8Encoding(false));File.Move(tmp,file,true);
 }
 // the resolved scene is remembered like the files opened with the dialog (a project finds it after a restart);
 // with its catalog E57, if declared
 static object ResolveCatalog(Dataset scene,int index){
  string id=HashFile(scene.Path);scene.Id=id;files[id]=scene.Path;Remember(id,scene.Path);
  string? reference=ReferenceName(scene);
  return new{id,sha256=id,name=scene.Name,url="/data/"+id+"/"+Uri.EscapeDataString(Path.GetFileName(scene.Path)),catalogScene=index,reference,referenceId=reference!=null?"catalog-reference:"+index:null,upAxis=scene.UpAxis.Length>0?scene.UpAxis:null};
 }
 sealed class Catalog {public List<Dataset> Scenes{get;set;}=[];public string ReferenceCache{get;set;}="";public string ReferenceSource{get;set;}="";public string ReferenceSourceSHA256{get;set;}="";public string ReferenceCacheSHA256{get;set;}="";}
 static async Task<JsonElement> Body(HttpListenerContext c,long limit=16*1024*1024){
  if(c.Request.ContentLength64>limit)throw new InvalidDataException("Request too large.");
  return await JsonSerializer.DeserializeAsync<JsonElement>(c.Request.InputStream);
 }
 static double[] Array(JsonElement e,string key)=>e.GetProperty(key).EnumerateArray().Select(v=>v.GetDouble()).ToArray();
 static async Task Send(HttpListenerContext c,object value){c.Response.ContentType="application/json";await c.Response.OutputStream.WriteAsync(JsonSerializer.SerializeToUtf8Bytes(value,Json));}
 static async Task Handle(HttpListenerContext c,Catalog catalog){
  var request=c.Request;var path=request.Url!.AbsolutePath;
  if(request.Headers["Origin"] is string from && from!=origin)throw new UnauthorizedAccessException("Local application origin required.");
  lastSeen=DateTime.UtcNow;
  c.Response.Headers["Cache-Control"]="no-store";
  if(path=="/api/recorder"){
   string store=Environment.GetEnvironmentVariable("GS_RECORDER_TEST_STORE")??Path.Combine(UserPaths.Root,"Experiments");Directory.CreateDirectory(store);
   if(request.HttpMethod=="POST"){
    if(request.ContentLength64>128L*1024*1024)throw new InvalidDataException("Experiment exceeds 128 MB.");
    var record=await JsonSerializer.DeserializeAsync<JsonElement>(request.InputStream);string id=record.GetProperty("id").GetString()??"";
    if(id.Length<1||id.Length>100||id.Any(ch=>!char.IsAsciiLetterOrDigit(ch)&&ch!='-'&&ch!='_'))throw new InvalidDataException("Invalid experiment ID.");
    if(!record.TryGetProperty("samples",out var samples)||samples.ValueKind!=JsonValueKind.Array)throw new InvalidDataException("Missing samples.");
    string destination=Path.Combine(store,id+".json"),temporary=Path.Combine(store,id+"."+Guid.NewGuid().ToString("N")+".tmp");
    await File.WriteAllTextAsync(temporary,record.GetRawText());try{File.Move(temporary,destination,false);}finally{if(File.Exists(temporary))File.Delete(temporary);}
    await Send(c,new{saved=true,id,path=destination});return;
   }
   var records=Directory.EnumerateFiles(store,"*.json").Order().Select(p=>JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(p))).ToArray();
   await Send(c,new{experiments=records,store});return;
  }
  if(path=="/api/tracking-socket"){
   var accepted=await c.AcceptWebSocketAsync(null);
   await TrackingSocket(accepted.WebSocket);
   return;
  }
  if(path=="/api/catalog"){
   bool lazy=request.QueryString["lazy"]=="1";
   var scenes=catalog.Scenes.Select((s,i)=>(s,i)).Where(e=>File.Exists(e.s.Path)).Select(e=>lazy
    ? (object)new{id=e.s.Id,sha256=e.s.Id,name=e.s.Name,catalogIndex=e.i,reference=ReferenceName(e.s),referenceId=ReferenceName(e.s)!=null?"catalog-reference:"+e.i:null,upAxis=e.s.UpAxis.Length>0?e.s.UpAxis:null}
    : ResolveCatalog(e.s,e.i)).ToArray();
   await Send(c,new{scenes,referenceReady=reference!=null,referenceSource=catalog.ReferenceSource,referenceInfo,catalogNotes=catalogNotes.ToArray()});return;
  }
  if(path=="/api/catalog-up"){ /* vertical axis chosen by the user for a catalog scene, written in datasets.json */
   if(!int.TryParse(request.QueryString["index"],out int i)||i<0||i>=catalog.Scenes.Count)throw new FileNotFoundException("Unknown catalog scene.");
   var axis=request.QueryString["axis"]??"";
   if(axis is not ("+Z" or "-Z" or "+Y" or "-Y"))throw new ArgumentException("Unknown up axis.");
   catalog.Scenes[i].UpAxis=axis;SaveCatalogUpAxis(Path.Combine(root,"datasets.json"),i,axis);
   await Send(c,new{ok=true,index=i,upAxis=axis});return;
  }
  if(path=="/api/catalog-scene"){
   if(!int.TryParse(request.QueryString["index"],out int i)||i<0||i>=catalog.Scenes.Count)throw new FileNotFoundException("Unknown catalog scene.");
   var resolvedScene=ResolveCatalog(catalog.Scenes[i],i);
   // also for a catalog scene the E57 dialog starts from the folder of its PLY
   NativeDialogs.RememberSceneFolder(Path.GetDirectoryName(catalog.Scenes[i].Path),DialogLog);
   await Send(c,resolvedScene);return;
  }
  // display structure of the cloud (built with the KD index): header and table of the leaves,
  // then blocks of points (16 bytes: xyz float32 relative to the origin, r g b intensity).
  if(path=="/api/reference-display"){
   string? displayFile;Clouds.Info? info;
   referenceLock.EnterReadLock();try{info=referenceInfo;displayFile=info?.Display;}finally{referenceLock.ExitReadLock();}
   if(info==null||displayFile==null||!File.Exists(displayFile))throw new FileNotFoundException("No display structure for the current reference.");
   await Send(c,Clouds.DisplayMeta(displayFile,info.SourceSHA256));return;
  }
  if(path=="/api/reference-display-data"){
   string? displayFile;Clouds.Info? info;
   referenceLock.EnterReadLock();try{info=referenceInfo;displayFile=info?.Display;}finally{referenceLock.ExitReadLock();}
   if(info==null||displayFile==null||!File.Exists(displayFile))throw new FileNotFoundException("No display structure for the current reference.");
   if(!string.Equals(request.QueryString["source"],info.SourceSHA256,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("Reference changed.");
   long start=long.Parse(request.QueryString["start"]!),count=long.Parse(request.QueryString["count"]!);
   await using var stream=File.OpenRead(displayFile);
   var (offset,stored)=Clouds.DisplayRange(stream);
   if(start<0||count<0||start+count>stored||count>8_000_000)throw new ArgumentOutOfRangeException("count");
   stream.Seek(offset+start*Clouds.DisplayStride,SeekOrigin.Begin);
   c.Response.ContentType="application/octet-stream";c.Response.ContentLength64=count*Clouds.DisplayStride;
   byte[] buffer=new byte[1<<20];long left=count*Clouds.DisplayStride;
   while(left>0){int n=await stream.ReadAsync(buffer.AsMemory(0,(int)Math.Min(buffer.Length,left)));if(n<=0)break;await c.Response.OutputStream.WriteAsync(buffer.AsMemory(0,n));left-=n;}
   return;
  }
  if(path=="/api/select-folder"){ /* folder of the recorded sessions */
   string? folder=await NativeDialogs.Choose("folder",new Uri(origin).Port,DialogLog,request.QueryString["initial"]);
   if(folder==null){await Send(c,new{cancelled=true});return;}
   await Send(c,new{path=folder});return;
  }
  if(path=="/api/select-mesh"){ /* OBJ of the reference mesh; only the paths here, the Python service reads the file */
   string? meshes=await NativeDialogs.Choose("mesh",new Uri(origin).Port,DialogLog);
   if(meshes==null){await Send(c,new{cancelled=true});return;}
   await Send(c,new{paths=meshes.Split('\n')});return;
  }
  if(path=="/api/select"){
   bool cloud=request.QueryString["kind"]=="reference";
   string? chosen=await NativeDialogs.Choose(cloud?"reference":"gaussian",new Uri(origin).Port,DialogLog);   if(chosen==null){await Send(c,new{cancelled=true});return;}
   string id=HashFile(chosen);files[id]=chosen;
   Remember(id,chosen);
   await Send(c,new{id,sha256=id,name=Path.GetFileName(chosen),url="/data/"+id+"/"+Uri.EscapeDataString(Path.GetFileName(chosen))});return;
  }
  if(path=="/api/reference-clear"){
   Interlocked.Increment(ref referenceEpoch);foreach(var job in referenceJobs.Values)job.Cancel.Cancel();
   referenceLock.EnterWriteLock();try{reference?.Dispose();reference=null;referenceInfo=null;}finally{referenceLock.ExitWriteLock();}
   await Send(c,new{ready=false});return;
  }
  if(path=="/api/window-token"){await Send(c,new{title=NativeDialogs.ViewerTitle(new Uri(origin).Port)});return;}  if(path=="/api/reference-set"){
   var j=await Body(c);string id=j.GetProperty("id").GetString()!;
   await Send(c,await OpenReference(id,catalog,CancellationToken.None));return;  // no progress
  }
  if(path=="/api/reference-start"){
   var j=await Body(c);string source=j.GetProperty("id").GetString()!,id=Guid.NewGuid().ToString("N");
   var job=new ReferenceJob();referenceJobs[id]=job;
   _=Task.Run(async()=>{
    try{
     var result=await OpenReference(source,catalog,job.Cancel.Token,(phase,points,total)=>{lock(job){job.Phase=phase;job.Points=points;job.Total=total;if(Clouds.IsBuildPhase(phase))job.FirstTime=true;}});
     lock(job){job.Result=result;job.Status="complete";}
    }catch(OperationCanceledException){lock(job){job.Status="cancelled";job.Phase="Cancelled";}}
    catch(Exception e){RunLog("ERROR · E57 opening · "+e);lock(job){job.Error=e.GetBaseException().Message;job.Status="failed";}}
   });
   await Send(c,new{id});return;
  }
  if(path=="/api/reference-job"){
   if(!referenceJobs.TryGetValue(request.QueryString["id"]??"",out var job))throw new FileNotFoundException("Reference job not found.");
   object snapshot;lock(job)snapshot=new{job.Status,job.Phase,job.Points,job.Total,job.FirstTime,job.Error,job.Result};
   await Send(c,snapshot);return;
  }
  if(path=="/api/reference-cancel"){
   var j=await Body(c);if(referenceJobs.TryGetValue(j.GetProperty("id").GetString()!,out var job))job.Cancel.Cancel();
   await Send(c,new{ok=true});return;
  }
  // the open scene, however it was opened (dialog, catalog, recent file, project): the E57 dialog
  // will start from the folder of its PLY
  if(path=="/api/scene-opened"&&request.HttpMethod=="POST"){
   var j=await Body(c);string id=j.GetProperty("sha256").GetString()!;
   if(files.TryGetValue(id,out var opened)&&File.Exists(opened))NativeDialogs.RememberSceneFolder(Path.GetDirectoryName(opened),DialogLog);
   await Send(c,new{ok=true});return;
  }
  if(path=="/api/relink"){
   var j=await Body(c);string id=j.GetProperty("sha256").GetString()!;
   if(!files.TryGetValue(id,out var source)||!File.Exists(source)||HashFile(source)!=id)throw new FileNotFoundException("Select the original dataset with Open Gaussian Scene.");
   await Send(c,new{id,sha256=id,name=Path.GetFileName(source),url="/data/"+id+"/"+Uri.EscapeDataString(Path.GetFileName(source))});return;
  }
  if(path=="/api/ping"){await Send(c,new{ok=true});return;}
  if(path=="/api/client-log"&&request.HttpMethod=="POST"){  // start errors of the page, with details, in the host log
   var j=await Body(c,256*1024);
   lock(hostLogLock){Directory.CreateDirectory(Path.GetDirectoryName(HostLogPath)!);File.AppendAllText(HostLogPath,DateTime.UtcNow.ToString("O")+" page"+Environment.NewLine+j.GetRawText()+Environment.NewLine+Environment.NewLine);}
   await Send(c,new{ok=true,log=HostLogPath});return;
  }
  // Scene > New project; the project left becomes the one of "Resume last project" and goes into the history
  if(path=="/api/recovery-archive"&&request.HttpMethod=="POST"){
   string rec=Path.Combine(UserPaths.Root,"recovery-v2.json"),hist=Path.Combine(UserPaths.Root,"RecoveryHistory");
   if(File.Exists(rec)){File.Copy(rec,Path.Combine(UserPaths.Root,"recovery-previous.json"),true);Directory.CreateDirectory(hist);File.Copy(rec,Path.Combine(hist,"recovery-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+"-new-project.json"),true);File.Delete(rec);}
   await Send(c,new{ok=true});return;
  }
  if(path=="/api/recovery"){
   string saved=Path.Combine(UserPaths.Root,"recovery-v2.json");
   // ?slot=previous = the recovery copy as it was when the host started
   if(request.HttpMethod!="POST"&&request.QueryString["slot"]=="previous"){string prev=Path.Combine(UserPaths.Root,"recovery-previous.json");await Send(c,File.Exists(prev)?JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(prev)):(object)new{});return;}
   // display choices kept from one start to the next, outside the project
   if(request.QueryString["slot"]=="preferences"){string pref=Path.Combine(UserPaths.Root,"preferences.json");
    if(request.HttpMethod=="POST"){var data=await Body(c,1024*1024);string temp=pref+"."+Guid.NewGuid().ToString("N");File.WriteAllText(temp,data.GetRawText());File.Move(temp,pref,true);await Send(c,new{ok=true});}
    else await Send(c,File.Exists(pref)?JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(pref)):(object)new{});
    return;}
   if(request.HttpMethod=="POST"){
    // the recovery copy accepts projects up to 256 MB (16 MB is too small with many hundreds of points)
    var data=await Body(c,256L*1024*1024);string temp=saved+"."+Guid.NewGuid().ToString("N");
    File.WriteAllText(temp,data.GetRawText());File.Move(temp,saved,true);await Send(c,new{ok=true});
   }else await Send(c,File.Exists(saved)?JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(saved)):(object)new{});
   return;
  }
  if(path=="/api/reference"){
   var xyz=Array(await Body(c),"xyz");object result;
   referenceLock.EnterReadLock();
   try{if(reference==null)throw new InvalidOperationException("Choose a reference KD-tree.");result=reference.Query(xyz);}
   finally{referenceLock.ExitReadLock();}
   await Send(c,result);return;
  }
  if(path=="/api/track-raw"){
   var at=JsonSerializer.Deserialize<double[]>(request.QueryString["at"]!)!;
   var ao=JsonSerializer.Deserialize<double[]>(request.QueryString["previousOrigin"]!)!;
   var bo=JsonSerializer.Deserialize<double[]>(request.QueryString["origin"]!)!;
   int width=int.Parse(request.QueryString["width"]!),height=int.Parse(request.QueryString["height"]!);
   if(width<24||height<24||width>2048||height>2048)throw new InvalidDataException("Invalid tracking image size.");
   int pixels=checked(width*height);byte[] data=new byte[checked(pixels*2)];
   await request.InputStream.ReadExactlyAsync(data);
   using var a=new Mat(height,width,MatType.CV_8UC1);using var b=new Mat(height,width,MatType.CV_8UC1);
   Marshal.Copy(data,0,a.Data,pixels);Marshal.Copy(data,pixels,b.Data,pixels);
   var clock=Stopwatch.StartNew();
   bool ok=AdaptiveTracker.Track(a,b,new((float)(at[0]-ao[0]),(float)(at[1]-ao[1])),out var point,out double fb,out int window);
   ok=ok&&point.X>=12&&point.Y>=12&&point.X<width-12&&point.Y<height-12;
   await Send(c,new{ok,pixel=new[]{point.X+bo[0],point.Y+bo[1]},fb=double.IsFinite(fb)?(double?)fb:null,window,trackingMs=clock.Elapsed.TotalMilliseconds});return;
  }
  if(path=="/api/track"){
   var j=await Body(c);
   using var a=Cv2.ImDecode(Convert.FromBase64String(j.GetProperty("previous").GetString()!),ImreadModes.Grayscale);
   using var b=Cv2.ImDecode(Convert.FromBase64String(j.GetProperty("current").GetString()!),ImreadModes.Grayscale);
   if(a.Empty()||b.Empty()||a.Width>4096||b.Width>4096)throw new InvalidDataException("Invalid tracking image.");
   var at=Array(j,"at");var ao=Array(j,"previousOrigin");var bo=Array(j,"origin");
   bool ok=AdaptiveTracker.Track(a,b,new((float)(at[0]-ao[0]),(float)(at[1]-ao[1])),out var result,out double fb,out int window);
   var xy=new[]{result.X+bo[0],result.Y+bo[1]};
   ok=ok&&result.X>=12&&result.Y>=12&&result.X<b.Width-12&&result.Y<b.Height-12;
   await Send(c,new{ok,pixel=xy,fb=double.IsFinite(fb)?(double?)fb:null,window});return;
  }
  if(path=="/api/plan"){
   var j=await Body(c);
   if(j.GetProperty("method").GetString()=="Translation")await Send(c,TranslationPlan.Build(j.GetProperty("depth").GetDouble(),j.GetProperty("fx").GetDouble(),j.GetProperty("fy").GetDouble()).ToArray());
   else {var angles=j.GetProperty("angles").Deserialize<Dictionary<string,double>>(Json)!;await Send(c,AdaptivePlan.Cardinals(angles,j.GetProperty("mode").GetString()!));}
   return;
  }
  if(path=="/api/refine"){
   var j=await Body(c);var policy=new BranchStepPolicy(j.GetProperty("step").GetInt32());
   bool refined=policy.TryRefine(j.GetProperty("angle").GetInt32(),out int middle);
   await Send(c,new{refined,middle,step=policy.Step});return;
  }
  if(path=="/api/solve"){
   var j=await Body(c);var anchor=Array(j,"origin");
   var observations=j.GetProperty("observations").EnumerateArray().Select(o=>{
    var p=Array(o,"projection");if(p.Length!=12||p.Any(v=>!double.IsFinite(v)))throw new ArgumentException("Invalid calibrated projection.");
    var m=new double[3,4];for(int i=0;i<12;i++)m[i/4,i%4]=p[i];
    for(int i=0;i<3;i++)m[i,3]+=m[i,0]*anchor[0]+m[i,1]*anchor[1]+m[i,2]*anchor[2];
    return new Triangulator.Observation(m,o.GetProperty("u").GetDouble(),o.GetProperty("v").GetDouble());
   }).ToList();
   var s=Triangulator.Solve(observations,1.5);
   if(s.Success&&j.TryGetProperty("requireCenter",out var require)&&require.GetBoolean()&&!s.InlierIndices.Contains(0)){s.Success=false;s.Message="Original clicked observation rejected.";}
   await Send(c,new{s.Success,s.Message,xyz=s.X.Select((v,i)=>v+anchor[i]).ToArray(),s.Sigma,s.Rms,s.Used,inliers=s.InlierIndices,covariance=Enumerable.Range(0,9).Select(i=>s.Covariance[i/3,i%3]).ToArray()});return;
  }
  if(path=="/api/upload"){
   string name=System.IO.Path.GetFileName(request.QueryString["name"]??"");
   if(string.IsNullOrWhiteSpace(name))throw new ArgumentException("Filename required.");
   string id=Guid.NewGuid().ToString("N"),folder=Path.Combine(session,id);Directory.CreateDirectory(folder);
   string dest=Path.Combine(folder,name);
   await using(var output=File.Create(dest))await request.InputStream.CopyToAsync(output);
   id=HashFile(dest);files[id]=dest;Remember(id,dest);await Send(c,new{id,sha256=id,name,url="/data/"+id+"/"+Uri.EscapeDataString(name)});return;
  }
  string file;string? expectedDataHash=null;
  if(path.StartsWith("/data/")){
   var bits=path.Split('/');if(bits.Length<4||!files.TryGetValue(bits[2],out var source))throw new FileNotFoundException("Dataset not found.");
   file=Path.GetFullPath(Path.Combine(Path.GetDirectoryName(source)!,Uri.UnescapeDataString(string.Join('/',bits.Skip(3)))));
   var folder=Path.GetDirectoryName(source)!+Path.DirectorySeparatorChar;
   if(!file.StartsWith(folder,StringComparison.OrdinalIgnoreCase))throw new UnauthorizedAccessException();
   bool multi=Path.GetFileName(source) is "meta.json" or "lod-meta.json";
   if(multi){if(HashFile(source)!=bits[2])throw new InvalidDataException("Dataset changed. Reopen the original scene.");}
   else {
    if(!file.Equals(Path.GetFullPath(source),StringComparison.OrdinalIgnoreCase))throw new UnauthorizedAccessException();
    expectedDataHash=bits[2];
   }
  }else if(path.StartsWith("/licenses/")){  // license texts shown by About
   file=Path.GetFullPath(Path.Combine(root,"..","licenses",Path.GetFileName(Uri.UnescapeDataString(path))));
  }else{
   file=Path.GetFullPath(Path.Combine(root,"app",Uri.UnescapeDataString(path.TrimStart('/'))));
   if(path=="/")file=Path.Combine(root,"app","index.html");
   if(!file.StartsWith(Path.Combine(root,"app")+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new UnauthorizedAccessException();
  }
  if(!File.Exists(file)){c.Response.StatusCode=404;return;}
  c.Response.ContentType=Path.GetExtension(file).ToLowerInvariant() switch{".mjs" or ".js"=>"text/javascript",".txt" or ".md"=>"text/plain; charset=utf-8",".css"=>"text/css",".html"=>"text/html",".json"=>"application/json",".webp"=>"image/webp",".svg"=>"image/svg+xml",".png"=>"image/png",".ico"=>"image/x-icon",/* icon */".wasm"=>"application/wasm",_=>"application/octet-stream"};
  await using var input=File.OpenRead(file);
  if(expectedDataHash!=null && FileFingerprints.Get(input)!=expectedDataHash)throw new InvalidDataException("Dataset changed. Reopen the original file.");
  c.Response.ContentLength64=input.Length;await input.CopyToAsync(c.Response.OutputStream);
 }
 static bool MatchesHash(string path,string hash){
  return FileFingerprints.Get(path).Equals(hash,StringComparison.OrdinalIgnoreCase);
 }
 static void Remember(string hash,string path){
  string folder=Path.Combine(UserPaths.Root,"Recent");
  Directory.CreateDirectory(folder);string dest=Path.Combine(folder,hash+".json"),temp=dest+"."+Guid.NewGuid().ToString("N");
  File.WriteAllText(temp,JsonSerializer.Serialize(new KeyValuePair<string,string>(hash,path)));File.Move(temp,dest,true);
 }
 static async Task TrackingSocket(WebSocket socket){
  byte[] buffer=new byte[80040];
  using var previous=new Mat(200,200,MatType.CV_8UC1);
  using var current=new Mat(200,200,MatType.CV_8UC1);
  try{
   while(socket.State==WebSocketState.Open){
    int length=0;WebSocketReceiveResult part;
    do{
     if(length==buffer.Length)throw new InvalidDataException("Tracking message too large.");
     part=await socket.ReceiveAsync(new ArraySegment<byte>(buffer,length,buffer.Length-length),CancellationToken.None);
     if(part.MessageType==WebSocketMessageType.Close){await socket.CloseAsync(WebSocketCloseStatus.NormalClosure,"",CancellationToken.None);return;}
     length+=part.Count;
    }while(!part.EndOfMessage);
    if(length!=buffer.Length)throw new InvalidDataException("Tracking expects two 200 x 200 grayscale buffers.");
    lastSeen=DateTime.UtcNow;
    int id=BinaryPrimitives.ReadInt32LittleEndian(buffer.AsSpan(0,4));
    double x=BitConverter.ToDouble(buffer,8),y=BitConverter.ToDouble(buffer,16);
    int ax=BinaryPrimitives.ReadInt32LittleEndian(buffer.AsSpan(24,4)),ay=BinaryPrimitives.ReadInt32LittleEndian(buffer.AsSpan(28,4));
    int bx=BinaryPrimitives.ReadInt32LittleEndian(buffer.AsSpan(32,4)),by=BinaryPrimitives.ReadInt32LittleEndian(buffer.AsSpan(36,4));
    Marshal.Copy(buffer,40,previous.Data,40000);Marshal.Copy(buffer,40040,current.Data,40000);
    var clock=Stopwatch.StartNew();
    bool ok=AdaptiveTracker.Track(previous,current,new((float)(x-ax),(float)(y-ay)),out var p,out double fb,out int window);
    ok=ok&&p.X>=12&&p.Y>=12&&p.X<188&&p.Y<188;
    byte[] result=JsonSerializer.SerializeToUtf8Bytes(new{id,ok,pixel=new[]{p.X+bx,p.Y+by},fb=double.IsFinite(fb)?(double?)fb:null,window,trackingMs=clock.Elapsed.TotalMilliseconds},Json);
    await socket.SendAsync(result,WebSocketMessageType.Text,true,CancellationToken.None);
   }
  }finally{socket.Dispose();}
 }
 static string HashFile(string path){
  if(Path.GetFileName(path) is not ("meta.json" or "lod-meta.json"))return FileFingerprints.Get(path);
  string folder=Path.GetDirectoryName(path)!+Path.DirectorySeparatorChar;
  var assets=new SortedSet<string>(StringComparer.Ordinal){path};
  void Visit(string metadata){
   using var doc=JsonDocument.Parse(File.ReadAllText(metadata));
   void Read(JsonElement value){
    if(value.ValueKind==JsonValueKind.Object){foreach(var p in value.EnumerateObject())Read(p.Value);}
    else if(value.ValueKind==JsonValueKind.Array){foreach(var child in value.EnumerateArray())Read(child);}
    else if(value.ValueKind==JsonValueKind.String){
     string name=value.GetString()!;
     if(!(name.EndsWith(".webp",StringComparison.OrdinalIgnoreCase)||name.EndsWith(".sog",StringComparison.OrdinalIgnoreCase)||name.EndsWith(".json",StringComparison.OrdinalIgnoreCase)))return;
     string file=Path.GetFullPath(Path.Combine(Path.GetDirectoryName(metadata)!,name));
     if(!file.StartsWith(folder,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("Scene assets must stay within the selected folder.");
     if(assets.Add(file)&&file.EndsWith(".json",StringComparison.OrdinalIgnoreCase))Visit(file);
    }
   }Read(doc.RootElement);
  }
  Visit(path);using var hash=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
  foreach(string asset in assets){hash.AppendData(Encoding.UTF8.GetBytes(Path.GetRelativePath(folder,asset)));hash.AppendData(Convert.FromHexString(FileFingerprints.Get(asset)));}
  return Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant();
 }
}



