using System;
using System.Collections.Generic;
using System.Linq;
namespace RhinoHybridSurvey.StereoSnap;
internal static class Triangulator
{
    internal sealed record Observation(double[,] P,double U,double V);
    internal sealed class Answer
    {
        public bool Success; public string Message=""; public double[] X=new double[3];
        public double[] Sigma=new double[3];public int Used;public double Rms; public double[,] Covariance=new double[3,3]; public HashSet<int> InlierIndices=new();
    }
    static double[]? Solve3(double[,] a,double[] b)
    {
        double[,] m=new double[3,4];for(int i=0;i<3;i++){for(int j=0;j<3;j++)m[i,j]=a[i,j];m[i,3]=b[i];}
        for(int k=0;k<3;k++)
        {
            int p=k;for(int i=k+1;i<3;i++)if(Math.Abs(m[i,k])>Math.Abs(m[p,k]))p=i;
            if(Math.Abs(m[p,k])<1e-15)return null;
            for(int j=k;j<4;j++)(m[k,j],m[p,j])=(m[p,j],m[k,j]);
            double pivot=m[k,k];for(int j=k;j<4;j++)m[k,j]/=pivot;
            for(int i=0;i<3;i++)if(i!=k){double f=m[i,k];for(int j=k;j<4;j++)m[i,j]-=f*m[k,j];}
        }
        return new[]{m[0,3],m[1,3],m[2,3]};
    }
    static bool Project(Observation o,double[] x,out double u,out double v)
    {
        var p=o.P;double z=p[2,3];for(int j=0;j<3;j++)z+=p[2,j]*x[j];
        u=v=0;if(z<=1e-10)return false;
        double a=p[0,3],b=p[1,3];for(int j=0;j<3;j++){a+=p[0,j]*x[j];b+=p[1,j]*x[j];}
        u=a/z;v=b/z;return true;
    }
    static double[,]? Inverse3(double[,] a)
    {
        double[,] inv=new double[3,3];for(int j=0;j<3;j++)
        {
            double[] b=new double[3];b[j]=1;var x=Solve3(a,b);if(x==null)return null;
            for(int i=0;i<3;i++)inv[i,j]=x[i];
        }
        return inv;
    }
    internal static Answer Solve(List<Observation> all,double threshold)
    {
        var ans=new Answer();if(all.Count<3){ans.Message="Too few observations";return ans;}
        // Initial homogeneous ray intersection, no dependence on manually supplied pivot.
        var A=new double[3,3];var B=new double[3];
        foreach(var o in all)
        {
            for(int axis=0;axis<2;axis++)
            {
                double coord=axis==0?o.U:o.V;double[] row=new double[3];
                for(int j=0;j<3;j++)row[j]=coord*o.P[2,j]-o.P[axis,j];
                double rhs=o.P[axis,3]-coord*o.P[2,3];
                for(int i=0;i<3;i++){B[i]+=row[i]*rhs;for(int j=0;j<3;j++)A[i,j]+=row[i]*row[j];}
            }
        }
        var x0=Solve3(A,B);if(x0==null){ans.Message="Degenerate camera geometry";return ans;}
        var x=x0;var active=Enumerable.Range(0,all.Count).ToList();
        double[,] finalN=new double[3,3];
        for(int outer=0;outer<5;outer++)
        {
            for(int iter=0;iter<30;iter++)
            {
                double[,] N=new double[3,3];double[] rhs=new double[3];
                foreach(int k in active)
                {
                    var o=all[k];if(!Project(o,x,out var pu,out var pv))continue;
                    double[] e={o.U-pu,o.V-pv};double radial=Math.Sqrt(e[0]*e[0]+e[1]*e[1]);
                    double weight=1.0/Math.Sqrt(1.0+Math.Pow(radial/0.5,2));
                    double[,] J=new double[2,3];
                    for(int j=0;j<3;j++)
                    {
                        double[] trial=(double[])x.Clone();trial[j]+=1e-5;
                        if(!Project(o,trial,out var qu,out var qv))continue;
                        J[0,j]=(qu-pu)/1e-5;J[1,j]=(qv-pv)/1e-5;
                    }
                    for(int i=0;i<3;i++)for(int a=0;a<2;a++)
                    {
                        rhs[i]+=weight*J[a,i]*e[a];
                        for(int j=0;j<3;j++)N[i,j]+=weight*J[a,i]*J[a,j];
                    }
                }
                var dx=Solve3(N,rhs);if(dx==null){ans.Message="Singular normal matrix";return ans;}
                for(int j=0;j<3;j++)x[j]+=dx[j];
                if(Math.Sqrt(dx.Sum(t=>t*t))<1e-9)break;
            }
            var keep=new List<int>();
            foreach(int k in active)
            {
                if(Project(all[k],x,out var pu,out var pv) && Math.Sqrt(Math.Pow(pu-all[k].U,2)+Math.Pow(pv-all[k].V,2))<=threshold)keep.Add(k);
            }
            if(keep.Count<3){ans.Message="Too few inliers";return ans;}
            if(keep.Count==active.Count)break;
            active=keep;
        }
        double sse=0;foreach(int k in active)
        {
            var o=all[k];if(!Project(o,x,out var pu,out var pv))continue;
            double du=o.U-pu,dv=o.V-pv;sse+=du*du+dv*dv;
            double[,] J=new double[2,3];
            for(int j=0;j<3;j++)
            {
                double[] trial=(double[])x.Clone();trial[j]+=1e-5;
                Project(o,trial,out var qu,out var qv);
                J[0,j]=(qu-pu)/1e-5;J[1,j]=(qv-pv)/1e-5;
            }
            for(int i=0;i<3;i++)for(int j=0;j<3;j++)for(int a=0;a<2;a++)finalN[i,j]+=J[a,i]*J[a,j];
        }
        var covariance=Inverse3(finalN);if(covariance==null){ans.Message="Covariance singular";return ans;}
        double variance=sse/Math.Max(1,2*active.Count-3);
        for(int j=0;j<3;j++)ans.Sigma[j]=Math.Sqrt(Math.Max(0,covariance[j,j]*variance));
        for(int i=0;i<3;i++)for(int j=0;j<3;j++)ans.Covariance[i,j]=covariance[i,j]*variance;
        ans.InlierIndices=active.ToHashSet();
        ans.X=x;ans.Used=active.Count;ans.Rms=Math.Sqrt(sse/active.Count);ans.Success=true;return ans;
    }
}
