using System.Runtime.InteropServices;
internal sealed class Reference : IDisposable {
 [StructLayout(LayoutKind.Sequential)] internal struct XYZ { public double X,Y,Z; }
 [DllImport("SplatWorks.ReferenceIndex.dll",CallingConvention=CallingConvention.Cdecl,CharSet=CharSet.Unicode)] static extern nint ri_load(string path);
 [DllImport("SplatWorks.ReferenceIndex.dll",CallingConvention=CallingConvention.Cdecl)] static extern int ri_query(nint h,double x,double y,double z,out XYZ q,out double d2,out uint row);
 [DllImport("SplatWorks.ReferenceIndex.dll",CallingConvention=CallingConvention.Cdecl)] static extern void ri_free(nint h);
 [DllImport("SplatWorks.ReferenceIndex.dll",CallingConvention=CallingConvention.Cdecl)] static extern nint ri_begin(int count);
 [DllImport("SplatWorks.ReferenceIndex.dll",CallingConvention=CallingConvention.Cdecl)] static extern int ri_append(nint h,XYZ[] a,int count);
 [DllImport("SplatWorks.ReferenceIndex.dll",CallingConvention=CallingConvention.Cdecl)] static extern int ri_finish(nint h);
 [DllImport("SplatWorks.ReferenceIndex.dll",CallingConvention=CallingConvention.Cdecl,CharSet=CharSet.Unicode)] static extern int ri_save(nint h,string path);
 nint handle;
 internal Reference(string path){handle=ri_load(path);if(handle==0)throw new InvalidDataException("Reference KD-tree could not be loaded.");}
 internal Reference(int capacity=32768){handle=ri_begin(capacity);if(handle==0)throw new InvalidOperationException("Reference allocation failed.");}
 internal void Append(XYZ[] block,int count){if(ri_append(handle,block,count)!=count)throw new InvalidDataException("Reference append failed.");}
 internal void Finish(){if(ri_finish(handle)!=1)throw new IOException("KD-tree build failed.");}
 internal void Save(string path){if(ri_save(handle,path)!=1)throw new IOException("KD-tree save failed.");}
 internal object Query(double[] p){if(p.Length!=3||p.Any(v=>!double.IsFinite(v)))throw new ArgumentException("Finite XYZ required.");
  if(ri_query(handle,p[0],p[1],p[2],out var q,out var d2,out var row)!=1)throw new InvalidDataException("Reference query failed.");
  return new{measured=p,reference=new[]{q.X,q.Y,q.Z},delta=new[]{p[0]-q.X,p[1]-q.Y,p[2]-q.Z},distance=Math.Sqrt(d2),row};
 }
 public void Dispose(){if(handle!=0){ri_free(handle);handle=0;}GC.SuppressFinalize(this);}
 ~Reference(){Dispose();}
}

