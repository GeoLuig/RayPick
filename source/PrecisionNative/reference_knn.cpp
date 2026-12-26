// Adapted from RhinoHybrid Survey v0.2.47 native/cloud_reference_index.cpp.
// nanoflann 2.0.1 remains the nearest-neighbour implementation (BSD license).
// Adapter changes: per-document handles, double coordinates, one build, deferred load.
#include <nanoflann.hpp>
#include <vector>
#include <memory>
#include <fstream>
#include <cmath>
#include <cstdint>
struct XYZ { double x,y,z; };
struct Cloud {
 std::vector<XYZ> points;
 size_t kdtree_get_point_count()const{return points.size();}
 double kdtree_get_pt(size_t i,size_t d)const{return d==0?points[i].x:d==1?points[i].y:points[i].z;}
 template<class B>bool kdtree_get_bbox(B&)const{return false;}
};
using Tree=nanoflann::KDTreeSingleIndexAdaptor<nanoflann::L2_Simple_Adaptor<double,Cloud>,Cloud,3,uint32_t>;
struct Index {Cloud cloud;std::unique_ptr<Tree> tree;};
#define API extern "C" __declspec(dllexport)
API void* ri_begin(int count){try{if(count<=0)return nullptr;auto p=std::make_unique<Index>();p->cloud.points.reserve(count);return p.release();}catch(...){return nullptr;}}
API void ri_free(Index* p){delete p;}
API int ri_append(Index* p,const XYZ* a,int n){try{if(!p||p->tree||!a||n<0)return -1;for(int i=0;i<n;i++)if(!std::isfinite(a[i].x)||!std::isfinite(a[i].y)||!std::isfinite(a[i].z))return -2;p->cloud.points.insert(p->cloud.points.end(),a,a+n);return n;}catch(...){return -3;}}
API int ri_finish(Index* p){try{if(!p||p->tree||p->cloud.points.empty())return -1;p->tree=std::make_unique<Tree>(3,p->cloud,nanoflann::KDTreeSingleIndexAdaptorParams(16));return 1;}catch(...){return -2;}}
API int ri_query(Index* p,double x,double y,double z,XYZ* out,double* d2,uint32_t* row){try{if(!p||!p->tree||!out||!d2||!row||!std::isfinite(x)||!std::isfinite(y)||!std::isfinite(z))return 0;double a[]{x,y,z};nanoflann::KNNResultSet<double,uint32_t> r(1);r.init(row,d2);p->tree->findNeighbors(r,a,nanoflann::SearchParameters());if(!r.size())return 0;*out=p->cloud.points[*row];return 1;}catch(...){return 0;}}
API uint64_t ri_bytes(Index* p){return p?p->cloud.points.capacity()*sizeof(XYZ)+(p->tree?p->tree->usedMemory(*p->tree):0):0;}
API int ri_save(Index* p,const wchar_t* path){try{if(!p||!p->tree)return -1;std::ofstream f(path,std::ios::binary|std::ios::trunc);uint64_t magic=0x3244495246535753ULL,n=p->cloud.points.size();f.write((char*)&magic,8);f.write((char*)&n,8);f.write((char*)p->cloud.points.data(),n*sizeof(XYZ));p->tree->saveIndex(f);f.flush();return f?1:-2;}catch(...){return -3;}}
API void* ri_load(const wchar_t* path){try{std::ifstream f(path,std::ios::binary);uint64_t magic=0,n=0;f.read((char*)&magic,8);f.read((char*)&n,8);if(!f||magic!=0x3244495246535753ULL||n==0||n>1000000000)return nullptr;auto p=std::make_unique<Index>();p->cloud.points.resize(n);f.read((char*)p->cloud.points.data(),n*sizeof(XYZ));if(!f)return nullptr;p->tree=std::make_unique<Tree>(3,p->cloud,nanoflann::KDTreeSingleIndexAdaptorParams(16,nanoflann::KDTreeSingleIndexAdaptorFlags::SkipInitialBuildIndex));p->tree->loadIndex(f);return f?p.release():nullptr;}catch(...){return nullptr;}}

// Research-only E57 neighborhood export; uses the same frozen cached index.
API int ri_knn(Index* p,double x,double y,double z,XYZ* out,double* d2,uint32_t* ids,int k){
 try{if(!p||!p->tree||!out||!d2||!ids||k<1||k>100)return 0;double a[]{x,y,z};nanoflann::KNNResultSet<double,uint32_t> result(k);result.init(ids,d2);p->tree->findNeighbors(result,a,nanoflann::SearchParameters());for(size_t i=0;i<result.size();i++)out[i]=p->cloud.points[ids[i]];return (int)result.size();}catch(...){return 0;}
}
