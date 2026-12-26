using OpenCvSharp;
using CvPoint2f=OpenCvSharp.Point2f;
namespace RhinoHybridSurvey.StereoSnap;
internal static class AdaptiveTracker
{
 internal static bool Adaptive=true;
    internal static bool Track(Mat prev,Mat next,CvPoint2f at,out CvPoint2f result,out double fb,out int usedWindow)
    {
        usedWindow=0;result=at;fb=double.PositiveInfinity;
        foreach(int window in Adaptive?new[]{21,31,41}:new[]{21}){
            int margin=window/2+1;
            if(at.X<margin||at.Y<margin||at.X>=prev.Width-margin||at.Y>=prev.Height-margin)continue;
            if(!TrackWindow(prev,next,at,window,out var candidate,out double roundtrip)||roundtrip>1.5)continue;
            if(candidate.X<margin||candidate.Y<margin||candidate.X>=next.Width-margin||candidate.Y>=next.Height-margin)continue;
            result=candidate;fb=roundtrip;usedWindow=window;return true;
        }
        return false;
    }
    static bool TrackWindow(Mat prev, Mat next, CvPoint2f at, int window, out CvPoint2f result, out double fb)
    {
        result = at;
        fb = double.PositiveInfinity;
        try
        {
            using var forwardPoints = new Mat(1, 1, MatType.CV_32FC2);
            using var forwardOutput = new Mat();
            using var forwardStatus = new Mat();
            using var forwardErrors = new Mat();
            forwardPoints.Set(0, 0, at);
            Cv2.CalcOpticalFlowPyrLK(prev, next, forwardPoints, forwardOutput,
                forwardStatus, forwardErrors, new OpenCvSharp.Size(window, window), 3,
                new TermCriteria(CriteriaTypes.Count | CriteriaTypes.Eps, 30, 0.01));
            if (forwardStatus.Empty() || forwardStatus.At<byte>(0, 0) == 0) return false;
            var tracked = forwardOutput.At<CvPoint2f>(0, 0);
            if (!float.IsFinite(tracked.X) || !float.IsFinite(tracked.Y)) return false;

            using var backwardPoints = new Mat(1, 1, MatType.CV_32FC2);
            using var backwardOutput = new Mat();
            using var backwardStatus = new Mat();
            using var backwardErrors = new Mat();
            backwardPoints.Set(0, 0, tracked);
            Cv2.CalcOpticalFlowPyrLK(next, prev, backwardPoints, backwardOutput,
                backwardStatus, backwardErrors, new OpenCvSharp.Size(window, window), 3,
                new TermCriteria(CriteriaTypes.Count | CriteriaTypes.Eps, 30, 0.01));
            if (backwardStatus.Empty() || backwardStatus.At<byte>(0, 0) == 0) return false;
            var returned = backwardOutput.At<CvPoint2f>(0, 0);
            fb = Math.Sqrt(Math.Pow(returned.X - at.X, 2) + Math.Pow(returned.Y - at.Y, 2));
            result = tracked;
            return double.IsFinite(fb);
        }
        catch (OpenCVException) { return false; }
    }
}
