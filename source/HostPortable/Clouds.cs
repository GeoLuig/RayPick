using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
internal static class Clouds {
 // Display/DisplayBytes = display structure of the cloud, built together with the KD index and cached like it
 internal sealed record Info(string Name,string SourceSHA256,string CoordinatesSHA256,int Count,string Cache,string CacheSHA256,string Importer,string? Display=null,long DisplayBytes=0);
 internal const int DisplayStride=16;           // xyz float32 relative to the origin + r g b intensity (bytes)
 const int DisplayHeader=128,LeafRecord=40,LeafMax=32768,MaxDepth=14,DisplayCap=25_000_000;
 static readonly byte[] DisplayMagic=Encoding.ASCII.GetBytes("NP1DISP1");
 internal static bool IsBuildPhase(string phase)=>phase.StartsWith("Reading reference",StringComparison.Ordinal)||phase.StartsWith("Building",StringComparison.Ordinal)||phase.StartsWith("Saving",StringComparison.Ordinal)||phase.Contains("display",StringComparison.OrdinalIgnoreCase);
 internal struct Rich { public Reference.XYZ P; public byte R,G,B; public float I; }
 internal sealed class Attributes { public bool Rgb,Intensity; public long Count; }

 // Note = why the new cache was not written next to the data (empty if it was, or if it was already cached).
 internal static (Reference Index,Info Metadata,bool Loaded,string Note) Open(string source,Func<string,string?>? knownCoordinates=null,CancellationToken cancel=default,Action<string,long,long>? progress=null,string? expectedSource=null){
  cancel.ThrowIfCancellationRequested();
  progress?.Invoke("Checking source fingerprint",0,0);
  using var original=File.OpenRead(source);
  string hash=FileFingerprints.Get(original);
  if(expectedSource!=null&&!hash.Equals(expectedSource,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("Reference changed. Select the original cloud again.");
  if(Path.GetExtension(source).Equals(".kd",StringComparison.OrdinalIgnoreCase)){
   using var reader=new BinaryReader(File.OpenRead(source));if(reader.ReadUInt64()!=0x3244495246535753UL)throw new InvalidDataException("Unsupported KD-tree cache.");long cachedCount=checked((long)reader.ReadUInt64());
   progress?.Invoke("Loading existing KD-tree",cachedCount,cachedCount);var index=new Reference(source);return (index,new Info(Path.GetFileName(source),hash,"Direct serialized index; coordinate fingerprint unavailable",checked((int)cachedCount),source,hash,"Serialized nanoflann index; no rebuild"),true,"");
  }
  // The search starts next to the E57 (<folder>\_gspicker_cache\ReferenceCache), then next to the app, then in the
  // profile (read only). The entry is found by the hash of the content (<hash>.json), whatever the path is.
  foreach(string existingRoot in UserPaths.ReferenceCaches(source).Distinct(StringComparer.OrdinalIgnoreCase)){
   string existingMetadata=Path.Combine(existingRoot,hash+".json");if(!File.Exists(existingMetadata))continue;
   Info? old=null;
   try{
    cancel.ThrowIfCancellationRequested();old=JsonSerializer.Deserialize<Info>(File.ReadAllText(existingMetadata))!;
    old=Relocated(old,existingRoot);
    using var input=File.OpenRead(old.Cache);
    if(!(old.SourceSHA256==hash&&FileFingerprints.Get(input).Equals(old.CacheSHA256,StringComparison.OrdinalIgnoreCase)))old=null;
   }catch(Exception e)when(e is IOException or JsonException or InvalidDataException or UnauthorizedAccessException){old=null;/* Invalid cache is not used; try the next compatible location. */}
   if(old==null)continue;
   cancel.ThrowIfCancellationRequested();
   if(!DisplayValid(old)){
    // A cache without the display structure in a read-only folder (profile, archive) is not completed there: it is rebuilt
    // completely in a writable folder (nothing is written on the system disk).
    if(!UserPaths.Writable(existingRoot))continue;
    // KD index already cached without the display structure: only the display structure is built, next to the index.
    try{
     long needDisplay=2*new FileInfo(source).Length+(256L<<20);
     if(UserPaths.FreeBytes(existingRoot)<needDisplay+UserPaths.Reserve)throw new IOException("Not enough free disk space for the display structure in "+existingRoot+".");
     var display=BuildDisplayOnly(source,knownCoordinates?.Invoke(hash),hash,existingRoot,cancel,progress);
     old=old with{Display=display.Path,DisplayBytes=display.Bytes};
     string temp=existingMetadata+"."+Guid.NewGuid().ToString("N");File.WriteAllText(temp,JsonSerializer.Serialize(old));File.Move(temp,existingMetadata,true);
    }catch(OperationCanceledException){throw;}
    catch(Exception e)when(e is IOException or InvalidDataException or UnauthorizedAccessException){/* The index can be used also without the display structure. */}
   }
   progress?.Invoke("Loading cached point cloud (no rebuild)",old.Count,old.Count);
   return (new Reference(old.Cache),old,true,"");
  }
  string? verifiedPayload=knownCoordinates?.Invoke(hash);
  string importer=verifiedPayload!=null?"Original Rhino double coordinate payload, fresh standalone nanoflann build":"Native cloud reader";
  // First build only where there is enough space. Measured on an E57 of 1.22 GB with 56 M points:
  // temporary PLY of the reader 1.51 GB (27 bytes per point) + KD index 1.97 GB + display structure 0.30 GB = 3.8 GB
  // at the peak, 3.1 times the file. The app asks for 3.5 times (2.5 for PLY/XYZ, which are not converted) + 256 MB.
  string buildInput=verifiedPayload??source;
  bool willConvert=Path.GetExtension(buildInput).ToLowerInvariant() ==".e57";
  long need=(long)((willConvert?3.5:2.5)*new FileInfo(buildInput).Length)+(256L<<20);
  // Next to the E57 if possible, otherwise next to the app; never on the system disk.
  string cacheRoot=UserPaths.ChooseCacheRoot(source,need,out string space)??throw new IOException(UserPaths.AppOnSystemDrive
   ? $"No folder can hold the index of this point cloud (not enough free space or no permission to write): about {UserPaths.GB(need)} needed, plus {UserPaths.GB(UserPaths.Reserve)} kept free ({space}). Free some disk space or move the app folder to a folder you can write to."
   : $"No folder outside the system drive {UserPaths.SystemDrive} can hold the index of this point cloud: about {UserPaths.GB(need)} needed, plus {UserPaths.GB(UserPaths.Reserve)} kept free ({space}). Free some space next to the E57 or next to the app, or set SWLAB_REFERENCE_CACHE_ROOT to a folder on a disk with room.");
  string note=space;
  Directory.CreateDirectory(cacheRoot);string metaFile=Path.Combine(cacheRoot,hash+".json");
  // files written by this build: if something goes wrong (disk full, cancelled) they are deleted, so there are no
  // incomplete indexes that take space and are useless (.kd without its .json)
  var written=new List<string>();
  string inputFile;bool converted=false;
  try{inputFile=Convert(buildInput,cacheRoot,cancel,progress,ref importer,out converted);}
  catch(IOException e){throw new IOException(e.Message+" ("+UserPaths.GB(UserPaths.FreeBytes(cacheRoot))+" free in "+cacheRoot+").",e);}
  Reference? result=null;
  var attrs=new Attributes();
  var points=Read(inputFile,n=>result=new Reference(n),attrs);
  using var coordHash=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
  var block=new Reference.XYZ[32768];int count=0,used=0;
  DisplayCollector? collector=null;
  try{
   foreach(var q in points){
    var p=q.P;
    result??=new Reference();
    collector??=new DisplayCollector(attrs.Count,attrs.Rgb,attrs.Intensity);
    if(used==0){cancel.ThrowIfCancellationRequested();progress?.Invoke("Reading reference coordinates",count,attrs.Count);}
    if(!double.IsFinite(p.X+p.Y+p.Z))throw new InvalidDataException("Reference contains non-finite coordinates.");
    block[used++]=p;count++;collector.Add(q);
    if(used==block.Length){result.Append(block,used);coordHash.AppendData(System.Runtime.InteropServices.MemoryMarshal.AsBytes(block.AsSpan(0,used)));used=0;}
   }
   if(count==0||result==null||collector==null)throw new InvalidDataException("Reference cloud is empty.");
   if(used>0){result.Append(block,used);coordHash.AppendData(System.Runtime.InteropServices.MemoryMarshal.AsBytes(block.AsSpan(0,used)));}
   cancel.ThrowIfCancellationRequested();progress?.Invoke("Building KD-tree",count,count);
   result.Finish();cancel.ThrowIfCancellationRequested();progress?.Invoke("Saving KD-tree",count,count);
   string cache=Path.Combine(cacheRoot,hash+"-"+Guid.NewGuid().ToString("N")+".kd");written.Add(cache);
   try{result.Save(cache);}
   catch(IOException e){throw new IOException("Saving the E57 index failed, probably for lack of disk space ("+UserPaths.GB(UserPaths.FreeBytes(cacheRoot))+" free in "+cacheRoot+"). Partial files removed.",e);}
   string? display=null;long displayBytes=0;
   string displayPath=Path.Combine(cacheRoot,hash+"-display-"+Guid.NewGuid().ToString("N")+".bin");written.Add(displayPath);written.Add(displayPath+".tmp");
   try{(display,displayBytes)=WriteDisplay(collector,displayPath,count,cancel,progress);}
   catch(Exception e)when(e is IOException or InvalidDataException or UnauthorizedAccessException or OutOfMemoryException){display=null;TryDelete(displayPath);TryDelete(displayPath+".tmp");}
   string fingerprint;using(var saved=File.OpenRead(cache))fingerprint=FileFingerprints.Get(saved);
   var info=new Info(Path.GetFileName(source),hash,System.Convert.ToHexString(coordHash.GetHashAndReset()).ToLowerInvariant(),count,cache,fingerprint,importer,display,displayBytes);
   string temp=metaFile+"."+Guid.NewGuid().ToString("N");written.Add(temp);File.WriteAllText(temp,JsonSerializer.Serialize(info));File.Move(temp,metaFile,true);
   return (result,info,false,note);
  }catch{result?.Dispose();foreach(string f in written)TryDelete(f);throw;}
  finally{if(converted)TryDelete(inputFile);}
 }
 static void TryDelete(string path){try{if(File.Exists(path))File.Delete(path);}catch(Exception e)when(e is IOException or UnauthorizedAccessException){}}
 // An entry copied or moved with its folder stays valid. The file with the same name NEXT TO the entry is used, if it
 // exists (folder copied to another disk or PC: the absolute paths in the entry are the old ones);
 // otherwise the written path. The hash of the .kd is checked later in any case.
 static Info Relocated(Info info,string folder){
  string Near(string? p)=>p==null?p!:(File.Exists(Path.Combine(folder,Path.GetFileName(p)))?Path.Combine(folder,Path.GetFileName(p)):p);
  return info with{Cache=Near(info.Cache),Display=info.Display==null?null:Near(info.Display)};
 }
 static bool DisplayValid(Info info)=>info.Display!=null&&File.Exists(info.Display)&&new FileInfo(info.Display).Length==info.DisplayBytes&&info.DisplayBytes>DisplayHeader;
 // E57: conversion to binary PLY with e57_reader.py (libE57Format through the pye57 module, in the Python
 // of the app). The PLY also has RGB and intensity. The reader writes "PROGRESS <read> <total>".
 static string Convert(string inputFile,string cacheRoot,CancellationToken cancel,Action<string,long,long>? progress,ref string importer,out bool converted){
  converted=false;
  string ext=Path.GetExtension(inputFile).ToLowerInvariant();
  if(ext is ".las" or ".laz")throw new InvalidDataException("Unsupported reference cloud format. Choose an E57 reference cloud.");
  if(ext!=".e57")return inputFile;
  progress?.Invoke("Reading reference cloud",0,0);cancel.ThrowIfCancellationRequested();
  string python=Path.Combine(UserPaths.AppBase,"runtime","python","python.exe"),script=Path.Combine(UserPaths.AppBase,"e57_reader.py");
  if(!File.Exists(python)||!File.Exists(script))throw new FileNotFoundException("The E57 reader is missing. Extract the complete application archive.");
  string output=Path.Combine(cacheRoot,"e57-"+Guid.NewGuid().ToString("N")+".ply");
  try{
   var options=new ProcessStartInfo(python){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8};
   foreach(var a in new[]{"-B","-X","utf8",script,inputFile,output})options.ArgumentList.Add(a);
   using var process=Process.Start(options)!;
   long read=0,total=0,written=-1;var errors=new StringBuilder();
   process.OutputDataReceived+=(_,e)=>{var p=e.Data?.Split(' ');if(p is not {Length:3}||!long.TryParse(p[1],out long x)||!long.TryParse(p[2],out long y))return;
    if(p[0]=="PROGRESS"){Interlocked.Exchange(ref total,y);Interlocked.Exchange(ref read,x);}else if(p[0]=="DONE")Interlocked.Exchange(ref written,x);};
   process.ErrorDataReceived+=(_,e)=>{if(e.Data!=null)lock(errors)errors.AppendLine(e.Data);};
   process.BeginOutputReadLine();process.BeginErrorReadLine();
   long shown=-1;
   while(!process.WaitForExit(100)){
    if(cancel.IsCancellationRequested){process.Kill(true);process.WaitForExit();cancel.ThrowIfCancellationRequested();}
    long now=Interlocked.Read(ref read);if(now!=shown){shown=now;progress?.Invoke("Reading reference cloud",now,Interlocked.Read(ref total));}
   }
   process.WaitForExit();  // also waits for the end of the two outputs
   if(process.ExitCode!=0||Interlocked.Read(ref written)<=0||!File.Exists(output)){
    string text;lock(errors)text=errors.ToString().Trim();
    throw new IOException(text.Length>0?text:"E57 reading failed (exit code "+process.ExitCode+").");
   }
  }catch{File.Delete(output);throw;}
  importer=E57Importer;converted=true;
  return output;
 }
 const string E57Importer="RayPick e57_reader (libE57Format through pye57 0.5.0)";
 // Index already cached: the cloud is read again only for the display structure (the index is not rebuilt).
 static (string Path,long Bytes) BuildDisplayOnly(string source,string? verifiedPayload,string hash,string cacheRoot,CancellationToken cancel,Action<string,long,long>? progress){
  string importer="";
  string inputFile=Convert(verifiedPayload??source,cacheRoot,cancel,progress,ref importer,out bool converted);
  try{
   var attrs=new Attributes();DisplayCollector? collector=null;long count=0;
   foreach(var q in Read(inputFile,_=>{},attrs)){
    collector??=new DisplayCollector(attrs.Count,attrs.Rgb,attrs.Intensity);
    if((count&32767)==0){cancel.ThrowIfCancellationRequested();progress?.Invoke("Reading coordinates for the display structure",count,attrs.Count);}
    if(!double.IsFinite(q.P.X+q.P.Y+q.P.Z))throw new InvalidDataException("Reference contains non-finite coordinates.");
    collector.Add(q);count++;
   }
   if(collector==null||count==0)throw new InvalidDataException("Reference cloud is empty.");
   return WriteDisplay(collector,Path.Combine(cacheRoot,hash+"-display-"+Guid.NewGuid().ToString("N")+".bin"),count,cancel,progress);
  }finally{if(converted)File.Delete(inputFile);}
 }

 // ------------------------------------------------------------------------------------------------ display structure
 // float32 coordinates relative to the first point (then to the box center), colors and intensity. Above DisplayCap points,
 // one point every k is kept (the cloud used to measure, that is the KD index, stays complete).
 sealed class DisplayCollector{
  public readonly int Step;public readonly bool Rgb,Intensity;
  public double Ox,Oy,Oz;bool first=true;long seen;
  public float[] Pos;public byte[] Col;public float[] Inten;public int N;
  public DisplayCollector(long expected,bool rgb,bool intensity){
   Rgb=rgb;Intensity=intensity;Step=(int)Math.Max(1,(expected+DisplayCap-1)/DisplayCap);
   int capacity=expected>0?(int)Math.Min(DisplayCap+1,expected/Step+1):1<<20;
   Pos=new float[3L*capacity];Col=new byte[3L*capacity];Inten=intensity?new float[capacity]:[];
  }
  public void Add(in Rich q){
   if(seen++%Step!=0)return;
   if(first){Ox=q.P.X;Oy=q.P.Y;Oz=q.P.Z;first=false;}
   if(N*3>=Pos.Length){int cap=Math.Min(DisplayCap+1,Math.Max(N*2,1024));if(cap<=N)return;Array.Resize(ref Pos,3*cap);Array.Resize(ref Col,3*cap);if(Intensity)Array.Resize(ref Inten,cap);}
   Pos[3*N]=(float)(q.P.X-Ox);Pos[3*N+1]=(float)(q.P.Y-Oy);Pos[3*N+2]=(float)(q.P.Z-Oz);
   Col[3*N]=q.R;Col[3*N+1]=q.G;Col[3*N+2]=q.B;if(Intensity)Inten[N]=q.I;N++;
  }
 }
 static (string Path,long Bytes) WriteDisplay(DisplayCollector d,string path,long sourceCount,CancellationToken cancel,Action<string,long,long>? progress){
  int n=d.N;progress?.Invoke("Building the display structure",0,n);
  float[] P=d.Pos;
  float x0=float.MaxValue,y0=float.MaxValue,z0=float.MaxValue,x1=float.MinValue,y1=float.MinValue,z1=float.MinValue;
  for(int i=0;i<n;i++){float x=P[3*i],y=P[3*i+1],z=P[3*i+2];if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;if(z<z0)z0=z;if(z>z1)z1=z;}
  // origin at the box center: small and symmetric float32 coordinates
  double cx=0.5*((double)x0+x1),cy=0.5*((double)y0+y1),cz=0.5*((double)z0+z1);
  for(int i=0;i<n;i++){P[3*i]=(float)(P[3*i]-cx);P[3*i+1]=(float)(P[3*i+1]-cy);P[3*i+2]=(float)(P[3*i+2]-cz);}
  double ox=d.Ox+cx,oy=d.Oy+cy,oz=d.Oz+cz;
  x0=(float)(x0-cx);x1=(float)(x1-cx);y0=(float)(y0-cy);y1=(float)(y1-cy);z0=(float)(z0-cz);z1=(float)(z1-cz);
  // intensity → 0..255 between the 1st and the 99th percentile
  float lo=0,hi=1;byte[] ib=new byte[n];bool varies=false;
  if(d.Intensity&&n>0){
   float mn=float.MaxValue,mx=float.MinValue;for(int i=0;i<n;i++){float v=d.Inten[i];if(float.IsFinite(v)){if(v<mn)mn=v;if(v>mx)mx=v;}}
   varies=mx>mn;  // some E57 files have the intensity field but it is constant: this is reported and the interface does not offer it
   if(mx>mn){
    var hist=new long[4096];double scale=4095.0/(mx-mn);for(int i=0;i<n;i++){float v=d.Inten[i];if(float.IsFinite(v))hist[(int)((v-mn)*scale)]++;}
    long acc=0,a=(long)(0.01*n),b=(long)(0.99*n);int ia=0,ibn=4095;bool fa=false;
    for(int k=0;k<4096;k++){acc+=hist[k];if(!fa&&acc>=a){ia=k;fa=true;}if(acc>=b){ibn=k;break;}}
    lo=(float)(mn+ia/scale);hi=(float)(mn+(ibn+1)/scale);if(hi<=lo)hi=lo+1e-6f;
   }else{lo=mn;hi=mn+1;}
   float inv=255f/(hi-lo);for(int i=0;i<n;i++){float v=(d.Inten[i]-lo)*inv;ib[i]=(byte)Math.Clamp(float.IsFinite(v)?v:0,0,255);}
  }
  // octree: leaves of at most LeafMax points; the points of each leaf are contiguous and shuffled, so each prefix
  // of the leaf is a uniform sample of the leaf (general view = prefixes, full density = whole leaf)
  int[] perm=new int[n],tmp=new int[n];for(int i=0;i<n;i++)perm[i]=i;
  var leaves=new List<(int Start,int Count)>();int[] counts=new int[8],starts=new int[8];
  void Split(int start,int count,float ax,float ay,float az,float bx,float by,float bz,int depth){
   if(count<=LeafMax||depth>=MaxDepth){leaves.Add((start,count));return;}
   float mx=0.5f*(ax+bx),my=0.5f*(ay+by),mz=0.5f*(az+bz);
   int Oct(int i)=>(P[3*i]>=mx?1:0)|(P[3*i+1]>=my?2:0)|(P[3*i+2]>=mz?4:0);
   Array.Clear(counts);for(int k=start;k<start+count;k++)counts[Oct(perm[k])]++;
   int[] c=(int[])counts.Clone(),s=new int[8];int run=start;for(int o=0;o<8;o++){s[o]=run;run+=c[o];}
   int[] w=(int[])s.Clone();for(int k=start;k<start+count;k++){int i=perm[k];tmp[w[Oct(i)]++]=i;}
   Array.Copy(tmp,start,perm,start,count);
   for(int o=0;o<8;o++)if(c[o]>0)Split(s[o],c[o],(o&1)!=0?mx:ax,(o&2)!=0?my:ay,(o&4)!=0?mz:az,(o&1)!=0?bx:mx,(o&2)!=0?by:my,(o&4)!=0?bz:mz,depth+1);
  }
  Split(0,n,x0,y0,z0,x1,y1,z1,0);
  cancel.ThrowIfCancellationRequested();progress?.Invoke("Building the display structure",n/2,n);
  var rng=new Random(20261130);
  foreach(var (start,count) in leaves)for(int k=count-1;k>0;k--){int j=rng.Next(k+1);(perm[start+k],perm[start+j])=(perm[start+j],perm[start+k]);}
  string temp=path+".tmp";long pointsOffset=DisplayHeader+(long)leaves.Count*LeafRecord;
  using(var fs=new FileStream(temp,FileMode.Create,FileAccess.Write,FileShare.None,1<<20))
  using(var bw=new BinaryWriter(fs)){
   bw.Write(DisplayMagic);bw.Write(1);bw.Write((d.Rgb?1:0)|(d.Intensity?2:0)|(varies?4:0));bw.Write((long)n);bw.Write(sourceCount);
   bw.Write(ox);bw.Write(oy);bw.Write(oz);bw.Write(x0);bw.Write(y0);bw.Write(z0);bw.Write(x1);bw.Write(y1);bw.Write(z1);
   bw.Write(leaves.Count);bw.Write(DisplayStride);bw.Write(pointsOffset);bw.Write(lo);bw.Write(hi);bw.Write(d.Step);
   while(fs.Position<DisplayHeader)bw.Write((byte)0);
   long first=0;
   foreach(var (start,count) in leaves){
    float a0=float.MaxValue,a1=float.MaxValue,a2=float.MaxValue,b0=float.MinValue,b1=float.MinValue,b2=float.MinValue;
    for(int k=start;k<start+count;k++){int i=perm[k];float x=P[3*i],y=P[3*i+1],z=P[3*i+2];if(x<a0)a0=x;if(x>b0)b0=x;if(y<a1)a1=y;if(y>b1)b1=y;if(z<a2)a2=z;if(z>b2)b2=z;}
    bw.Write(a0);bw.Write(a1);bw.Write(a2);bw.Write(b0);bw.Write(b1);bw.Write(b2);bw.Write(first);bw.Write(count);bw.Write(0);first+=count;
   }
   int written=0;
   foreach(var (start,count) in leaves)for(int k=start;k<start+count;k++){
    int i=perm[k];bw.Write(P[3*i]);bw.Write(P[3*i+1]);bw.Write(P[3*i+2]);
    bw.Write(d.Col[3*i]);bw.Write(d.Col[3*i+1]);bw.Write(d.Col[3*i+2]);bw.Write(ib[i]);
    if((++written&262143)==0){cancel.ThrowIfCancellationRequested();progress?.Invoke("Saving the display structure",written,n);}
   }
  }
  File.Move(temp,path,true);
  return (path,new FileInfo(path).Length);
 }
 internal static (long Offset,long Stored) DisplayRange(Stream input){
  var br=new BinaryReader(input,Encoding.ASCII,true);input.Seek(0,SeekOrigin.Begin);
  if(!br.ReadBytes(8).AsSpan().SequenceEqual(DisplayMagic))throw new InvalidDataException("Unsupported display structure.");
  input.Seek(16,SeekOrigin.Begin);long stored=br.ReadInt64();input.Seek(88,SeekOrigin.Begin);long offset=br.ReadInt64();
  return (offset,stored);
 }
 internal static object DisplayMeta(string file,string sourceSha){
  using var input=File.OpenRead(file);var br=new BinaryReader(input);
  if(!br.ReadBytes(8).AsSpan().SequenceEqual(DisplayMagic))throw new InvalidDataException("Unsupported display structure.");
  int version=br.ReadInt32(),flags=br.ReadInt32();long stored=br.ReadInt64(),sourceCount=br.ReadInt64();
  double ox=br.ReadDouble(),oy=br.ReadDouble(),oz=br.ReadDouble();
  float[] min={br.ReadSingle(),br.ReadSingle(),br.ReadSingle()},max={br.ReadSingle(),br.ReadSingle(),br.ReadSingle()};
  int leafCount=br.ReadInt32(),stride=br.ReadInt32();long offset=br.ReadInt64();float lo=br.ReadSingle(),hi=br.ReadSingle();int step=br.ReadInt32();
  input.Seek(DisplayHeader,SeekOrigin.Begin);
  var leaves=new double[leafCount][];
  for(int i=0;i<leafCount;i++){
   var l=new double[8];for(int k=0;k<6;k++)l[k]=br.ReadSingle();l[6]=br.ReadInt64();l[7]=br.ReadInt32();br.ReadInt32();leaves[i]=l;
  }
  return new{source=sourceSha,version,rgb=(flags&1)!=0,intensity=(flags&2)!=0,intensityVaries=(flags&4)!=0,count=stored,sourceCount,step,origin=new[]{ox,oy,oz},min,max,stride,intensityRange=new[]{lo,hi},bytes=new FileInfo(file).Length,leaves};
 }

 // ------------------------------------------------------------------------------------------------ readers
 static IEnumerable<Rich> Read(string file,Action<int> reserve,Attributes attrs){
  if(Path.GetExtension(file).Equals(".kd",StringComparison.OrdinalIgnoreCase)){
   using var reader=new BinaryReader(File.OpenRead(file));
   if(reader.ReadUInt64()!=0x3244495246535753UL)throw new InvalidDataException("Unsupported reference cache.");
   ulong count=reader.ReadUInt64();attrs.Count=(long)count;
   for(ulong i=0;i<count;i++)yield return new(){P=new(){X=reader.ReadDouble(),Y=reader.ReadDouble(),Z=reader.ReadDouble()}};
   yield break;
  }
  if(Path.GetExtension(file).Equals(".ply",StringComparison.OrdinalIgnoreCase)){
   using var stream=File.OpenRead(file);using var reader=new BinaryReader(stream);
   string Line(){var b=new List<byte>();byte c;while((c=reader.ReadByte())!=10){if(c!=13)b.Add(c);if(b.Count>65536)throw new InvalidDataException("PLY line too long.");}return Encoding.ASCII.GetString(b.ToArray());}
   if(Line()!="ply")throw new InvalidDataException("Invalid PLY cloud.");
   var fields=new List<(string Type,string Name)>();int count=0;bool vertex=false,binary=false,ascii=false;
   for(string line=Line();line!="end_header";line=Line()){
    var p=line.Split(' ',StringSplitOptions.RemoveEmptyEntries);
    if(p[0]=="format"){binary=p[1]=="binary_little_endian";ascii=p[1]=="ascii";}
    if(p[0]=="element"){vertex=p[1]=="vertex";if(vertex)count=int.Parse(p[2]);}
    if(p[0]=="property"&&vertex){if(p[1]=="list")throw new InvalidDataException("List properties in vertex are unsupported.");fields.Add((p[1],p[2]));}
   }
   if(!binary&&!ascii)throw new InvalidDataException("Use binary little-endian or ASCII PLY.");
   if(!fields.Any(f=>f.Name=="x")||!fields.Any(f=>f.Name=="y")||!fields.Any(f=>f.Name=="z"))throw new InvalidDataException("PLY XYZ required.");
   // colors (red/green/blue, 8 bit) and intensity (e.g. scalar_Intensity), if present
   int Find(Func<string,bool> match)=>fields.FindIndex(f=>match(f.Name));
   int fr=Find(n=>n is "red" or "r"),fg=Find(n=>n is "green" or "g"),fb=Find(n=>n is "blue" or "b"),fi=Find(n=>n.Contains("intensity",StringComparison.OrdinalIgnoreCase));
   bool rgb=fr>=0&&fg>=0&&fb>=0&&fields[fr].Type is "uchar" or "uint8"&&fields[fg].Type is "uchar" or "uint8"&&fields[fb].Type is "uchar" or "uint8";
   attrs.Rgb=rgb;attrs.Intensity=fi>=0;attrs.Count=count;
   if(binary){
    int Width(string t)=>t switch{"char" or "int8" or "uchar" or "uint8"=>1,"short" or "int16" or "ushort" or "uint16"=>2,
      "float" or "float32" or "int" or "int32" or "uint" or "uint32"=>4,"double" or "float64"=>8,_=>throw new InvalidDataException("Unknown PLY scalar")};
    var at=new (int Offset,string Type)[fields.Count];int stride=0;
    for(int k=0;k<fields.Count;k++){at[k]=(stride,fields[k].Type);stride=checked(stride+Width(fields[k].Type));}
    int[] xyz={fields.FindIndex(f=>f.Name=="x"),fields.FindIndex(f=>f.Name=="y"),fields.FindIndex(f=>f.Name=="z")};
    if(count<=0||(long)count*stride>stream.Length-stream.Position)throw new InvalidDataException("Invalid PLY row count or size.");
    reserve(count);
    int batch=Math.Min(32768,Math.Max(1,(4<<20)/stride));byte[] raw=new byte[checked(batch*stride)];
    double Value(int row,int k){
     var p=at[k];int i=row+p.Offset;
     return p.Type switch{"float" or "float32"=>BitConverter.ToSingle(raw,i),"double" or "float64"=>BitConverter.ToDouble(raw,i),
      "char" or "int8"=>unchecked((sbyte)raw[i]),"uchar" or "uint8"=>raw[i],"short" or "int16"=>BitConverter.ToInt16(raw,i),
      "ushort" or "uint16"=>BitConverter.ToUInt16(raw,i),"int" or "int32"=>BitConverter.ToInt32(raw,i),
      "uint" or "uint32"=>BitConverter.ToUInt32(raw,i),_=>throw new InvalidDataException("Unknown XYZ type")};
    }
    for(int a=0;a<count;){
     int rows=Math.Min(batch,count-a);stream.ReadExactly(raw,0,checked(rows*stride));
     for(int j=0;j<rows;j++){int s=j*stride;
      var q=new Rich{P=new(){X=Value(s,xyz[0]),Y=Value(s,xyz[1]),Z=Value(s,xyz[2])}};
      if(rgb){q.R=raw[s+at[fr].Offset];q.G=raw[s+at[fg].Offset];q.B=raw[s+at[fb].Offset];}
      if(fi>=0)q.I=(float)Value(s,fi);
      yield return q;}
     a+=rows;
    }
    yield break;
   }
   for(int i=0;i<count;i++){
    var values=Line().Split((char[]?)null,StringSplitOptions.RemoveEmptyEntries);
    var q=new Rich();
    for(int j=0;j<fields.Count;j++){
     var f=fields[j];double v=double.Parse(values[j],CultureInfo.InvariantCulture);
     if(f.Name=="x")q.P.X=v;else if(f.Name=="y")q.P.Y=v;else if(f.Name=="z")q.P.Z=v;
     else if(rgb&&j==fr)q.R=(byte)v;else if(rgb&&j==fg)q.G=(byte)v;else if(rgb&&j==fb)q.B=(byte)v;else if(j==fi)q.I=(float)v;
    }yield return q;
   }yield break;
  }
  foreach(string line in File.ReadLines(file)){
   var s=line.Trim();if(s.Length==0||s.StartsWith('#'))continue;
   var p=s.Split(new[]{' ','\t',',',';'},StringSplitOptions.RemoveEmptyEntries);
   if(p.Length<3)throw new InvalidDataException("XYZ requires at least three columns.");
   yield return new(){P=new(){X=double.Parse(p[0],CultureInfo.InvariantCulture),Y=double.Parse(p[1],CultureInfo.InvariantCulture),Z=double.Parse(p[2],CultureInfo.InvariantCulture)}};
  }
 }
}
