using System.Numerics;
using System.Diagnostics;
using System.Text.Json;
namespace SplatWorks.Metrology.Centres;

public readonly record struct D3(double X,double Y,double Z)
{
    public static D3 operator +(D3 a,D3 b)=>new(a.X+b.X,a.Y+b.Y,a.Z+b.Z);
    public static D3 operator -(D3 a,D3 b)=>new(a.X-b.X,a.Y-b.Y,a.Z-b.Z);
    public static D3 operator *(D3 a,double t)=>new(a.X*t,a.Y*t,a.Z*t);
    public double Dot(D3 b)=>X*b.X+Y*b.Y+Z*b.Z;
    public double Length=>Math.Sqrt(Dot(this));
    public Vector3 Float()=>new((float)X,(float)Y,(float)Z);
    public double[] Array()=>[X,Y,Z];
    public static D3 From(double[] a)=>a.Length==3?new(a[0],a[1],a[2]):throw new ArgumentException("Expected XYZ");
    public bool Finite=>double.IsFinite(X)&&double.IsFinite(Y)&&double.IsFinite(Z);
}
public readonly record struct Gaussian(Vector3 Centre,Vector3 Scale,Quaternion Rotation,float Alpha,int Id);
public sealed class GaussianIndex
{
    private readonly Gaussian[] rows;
    private readonly (D3 Lo,D3 Hi)[][] levels;
    public int Count=>rows.Length;
    public long EstimatedBytes=>rows.LongLength*48+levels.Sum(a=>a.LongLength*48);
    public GaussianIndex(Gaussian[] data)
    {
        if(data.Length==0)throw new ArgumentException("Empty Gaussian dataset");
        var low=data[0].Centre;var high=low;
        foreach(var g in data){
            if(!D3.From([(double)g.Centre.X,g.Centre.Y,g.Centre.Z]).Finite || !float.IsFinite(g.Alpha) ||
                !float.IsFinite(g.Scale.X+g.Scale.Y+g.Scale.Z)||g.Scale.X<=0||g.Scale.Y<=0||g.Scale.Z<=0||
                !float.IsFinite(g.Rotation.LengthSquared())||g.Rotation.LengthSquared()<1e-10)
                throw new ArgumentException("Invalid decoded Gaussian");
            low=Vector3.Min(low,g.Centre);high=Vector3.Max(high,g.Centre);
        }
        var span=Vector3.Max(high-low,new Vector3(1e-8f));var keys=new ulong[data.Length];
        for(int i=0;i<data.Length;i++){
            var p=(data[i].Centre-low)/span;
            uint key=Spread((uint)Math.Clamp(p.X*1023,0,1023))|
                (Spread((uint)Math.Clamp(p.Y*1023,0,1023))<<1)|(Spread((uint)Math.Clamp(p.Z*1023,0,1023))<<2);
            keys[i]=((ulong)key<<32)|(uint)i;
        }
        System.Array.Sort(keys);rows=new Gaussian[data.Length];
        for(int i=0;i<rows.Length;i++)rows[i]=data[(int)(keys[i]&0xffffffff)];
        var boxes=new (D3 Lo,D3 Hi)[(rows.Length+31)/32];
        for(int i=0;i<boxes.Length;i++){
            var lo=new Vector3(float.PositiveInfinity);var hi=new Vector3(float.NegativeInfinity);
            for(int j=i*32;j<Math.Min(rows.Length,i*32+32);j++){lo=Vector3.Min(lo,rows[j].Centre);hi=Vector3.Max(hi,rows[j].Centre);}
            boxes[i]=(new(lo.X,lo.Y,lo.Z),new(hi.X,hi.Y,hi.Z));
        }
        var all=new List<(D3 Lo,D3 Hi)[]> {boxes};
        while(boxes.Length>1){
            var parent=new (D3 Lo,D3 Hi)[(boxes.Length+1)/2];
            for(int i=0;i<parent.Length;i++){
                var x=boxes[2*i];var y=boxes[Math.Min(2*i+1,boxes.Length-1)];
                parent[i]=(new(Math.Min(x.Lo.X,y.Lo.X),Math.Min(x.Lo.Y,y.Lo.Y),Math.Min(x.Lo.Z,y.Lo.Z)),
                    new(Math.Max(x.Hi.X,y.Hi.X),Math.Max(x.Hi.Y,y.Hi.Y),Math.Max(x.Hi.Z,y.Hi.Z)));
            }
            all.Add(parent);boxes=parent;
        }
        levels=all.ToArray();
    }
    private static uint Spread(uint x){
        x&=1023;x=(x|(x<<16))&0x030000ff;x=(x|(x<<8))&0x0300f00f;
        x=(x|(x<<4))&0x030c30c3;return (x|(x<<2))&0x09249249;
    }
    private static bool Slab(double o,double d,double lo,double hi,ref double near,ref double far){
        if(Math.Abs(d)<1e-15)return o>=lo&&o<=hi;
        double a=(lo-o)/d,b=(hi-o)/d;near=Math.Max(near,Math.Min(a,b));far=Math.Min(far,Math.Max(a,b));return near<=far;
    }
    private static bool Intersects((D3 Lo,D3 Hi) b,D3 c,D3 r,double delta){
        double n=0,f=double.PositiveInfinity;
        return Slab(c.X,r.X,b.Lo.X-delta,b.Hi.X+delta,ref n,ref f)&&
            Slab(c.Y,r.Y,b.Lo.Y-delta,b.Hi.Y+delta,ref n,ref f)&&
            Slab(c.Z,r.Z,b.Lo.Z-delta,b.Hi.Z+delta,ref n,ref f);
    }
    public List<Gaussian> Query(D3 c,D3 r,double delta){
        if(!c.Finite||!r.Finite||r.Length==0||!double.IsFinite(delta)||delta<=0)throw new ArgumentException("Invalid ray or delta");
        r=r*(1/r.Length);
        var output=new List<Gaussian>();var stack=new Stack<(int Level,int Id)>();stack.Push((levels.Length-1,0));
        while(stack.TryPop(out var item)){
            if(!Intersects(levels[item.Level][item.Id],c,r,delta))continue;
            if(item.Level==0){
                for(int i=item.Id*32;i<Math.Min(rows.Length,(item.Id+1)*32);i++){
                    var g=rows[i];var v=new D3(g.Centre.X,g.Centre.Y,g.Centre.Z)-c;double t=v.Dot(r);
                    if(t>0&&(v-r*t).Length<=delta)output.Add(g);
                }
            }else{
                stack.Push((item.Level-1,item.Id*2));
                if(item.Id*2+1<levels[item.Level-1].Length)stack.Push((item.Level-1,item.Id*2+1));
            }
        }
        return output;
    }

    public object[] Nearest(D3 centre,int count){
        if(!centre.Finite||count<1||count>200)throw new ArgumentException("Invalid neighborhood");
        double DistanceBox((D3 Lo,D3 Hi) b){
            double dx=Math.Max(Math.Max(b.Lo.X-centre.X,centre.X-b.Hi.X),0);
            double dy=Math.Max(Math.Max(b.Lo.Y-centre.Y,centre.Y-b.Hi.Y),0);
            double dz=Math.Max(Math.Max(b.Lo.Z-centre.Z,centre.Z-b.Hi.Z),0);
            return dx*dx+dy*dy+dz*dz;
        }
        var todo=new PriorityQueue<(int Level,int Id),double>();
        var found=new PriorityQueue<(Gaussian G,double D),double>();
        todo.Enqueue((levels.Length-1,0),0);
        double worst=double.PositiveInfinity;
        while(todo.TryDequeue(out var node,out double bound)){
            if(bound>worst)break;
            if(node.Level==0){
                for(int i=node.Id*32;i<Math.Min(rows.Length,(node.Id+1)*32);i++){
                    var g=rows[i];var v=new D3(g.Centre.X,g.Centre.Y,g.Centre.Z)-centre;double d=v.Dot(v);
                    if(d>worst)continue;
                    found.Enqueue((g,d),-d);
                    if(found.Count>count)found.Dequeue();
                    if(found.Count==count)worst=found.Peek().D;
                }
            }else{
                for(int child=node.Id*2;child<Math.Min(levels[node.Level-1].Length,node.Id*2+2);child++){
                    double d=DistanceBox(levels[node.Level-1][child]);
                    if(d<=worst)todo.Enqueue((node.Level-1,child),d);
                }
            }
        }
        return found.UnorderedItems.Select(x=>x.Element).OrderBy(x=>x.D).ThenBy(x=>x.G.Id)
            .Select(x=>(object)new {id=x.G.Id,xyz=new double[]{x.G.Centre.X,x.G.Centre.Y,x.G.Centre.Z},distance=Math.Sqrt(x.D)}).ToArray();
    }
}
