namespace RhinoHybridSurvey.StereoSnap;
// Pixels specify a nominal disparity at a planning depth, not an image shift.
// The triangulator receives the actual metric camera poses, never this depth.
internal static class TranslationPlan {
 internal const int Step=5,Maximum=60;
 internal readonly record struct Offset(string Branch,int Pixels,double Right,double Up);
 internal static IEnumerable<Offset> Build(double depth,double fx,double fy){
  if(!double.IsFinite(depth+fx+fy)||depth<=0||fx<=0||fy<=0)throw new ArgumentOutOfRangeException(nameof(depth));
  foreach(var branch in new[]{"Right","Left","Up","Down"})for(int p=Step;p<=Maximum;p+=Step)
   yield return new(branch,p,branch=="Right"?p*depth/fx:branch=="Left"?-p*depth/fx:0,branch=="Up"?p*depth/fy:branch=="Down"?-p*depth/fy:0);
 }
 internal static bool Inside(double x,double y,int width,int height,int margin=12)=>double.IsFinite(x+y)&&x>=margin&&y>=margin&&x<width-margin&&y<height-margin;
}

