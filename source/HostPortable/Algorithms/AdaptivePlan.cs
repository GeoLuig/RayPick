namespace RhinoHybridSurvey.StereoSnap;
internal static class AdaptivePlan
{
    internal static string[] Cardinals(IReadOnlyDictionary<string,double> angles,string mode)
    {
        string[] order={"Right","Left","Up","Down"};
        if(mode=="OnlyDiagonal")return [];
        if(mode=="Full8Directions")return order;
        var needed=new HashSet<string>();
        foreach(var diagonal in new[]{"UpperRight","UpperLeft","LowerRight","LowerLeft"}){
            if(angles.TryGetValue(diagonal,out double reached)&&reached>=20)continue;
            needed.Add(diagonal.EndsWith("Right")?"Right":"Left");
            needed.Add(diagonal.StartsWith("Upper")?"Up":"Down");
        }
        return order.Where(needed.Contains).ToArray();
    }
}
