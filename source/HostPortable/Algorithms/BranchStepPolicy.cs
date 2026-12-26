namespace RhinoHybridSurvey.StereoSnap;
internal sealed class BranchStepPolicy
{
    internal int Step { get; private set; }
    internal BranchStepPolicy(int initial){if(initial is not (2 or 4))throw new ArgumentOutOfRangeException(nameof(initial));Step=initial;}
    internal bool TryRefine(int failedAngle,out int intermediate)
    {
        intermediate=failedAngle-2;
        if(Step!=4)return false;
        Step=2;return true;
    }
}
