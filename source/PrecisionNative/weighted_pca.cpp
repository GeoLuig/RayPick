#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
using Eigen = std::int64_t (*)(int,char,char,std::int64_t,double*,std::int64_t,double*);
extern "C" __declspec(dllexport) int rc4_pca(Eigen eig, int n,const double* xyz,const double* weights,
    const double* cov,double tolerance,double* centre,double* normal,double* thick,double* values){
    constexpr int limit=128;
    if(n<1||n>limit||!(tolerance>0)||!eig)return 0;
    double point[limit][3],residual[limit],work[limit],w[limit],matrix[9],s=0;
    for(int i=0;i<n;i++){
        w[i]=weights[i];for(int j=0;j<3;j++)point[i][j]=(xyz[3*i+j]-xyz[j])/tolerance;
    }
    for(int it=0;it<3;it++){
        s=0;std::fill(centre,centre+3,0.);std::fill(matrix,matrix+9,0.);
        for(int i=0;i<n;i++){s+=w[i];for(int j=0;j<3;j++)centre[j]+=w[i]*point[i][j];}
        if(!(s>0))return 0;
        for(int j=0;j<3;j++)centre[j]/=s;
        for(int i=0;i<n;i++){
            double d[3];for(int j=0;j<3;j++)d[j]=point[i][j]-centre[j];
            for(int j=0;j<3;j++)for(int k=0;k<=j;k++)matrix[j+3*k]+=w[i]*d[j]*d[k];
        }
        for(int j=0;j<3;j++)for(int k=0;k<=j;k++){
            matrix[j+3*k]/=s;
            if(cov){double sum=0;for(int i=0;i<n;i++)sum+=w[i]*(cov[i*9+j*3+k]/(tolerance*tolerance));matrix[j+3*k]+=.25*sum/s;}
        }
        if(eig(102,'V','L',3,matrix,3,values)!=0)return 0;
        if(values[2]<=0||values[1]-values[0]<1e-8*values[2])return 0;
        for(int j=0;j<3;j++)normal[j]=matrix[j];
        for(int i=0;i<n;i++){double x=0;for(int j=0;j<3;j++)x+=(point[i][j]-centre[j])*normal[j];work[i]=residual[i]=std::abs(x);}
        std::nth_element(work,work+n/2,work+n);double median=work[n/2];
        if(n%2==0)median=(median+*std::max_element(work,work+n/2))/2;
        const double scale=std::max(.125,1.4826*median);
        for(int i=0;i<n;i++)w[i]=weights[i]*std::min(1.,1.5*scale/std::max(residual[i],1e-15));
    }
    double v=0;s=0;
    for(int i=0;i<n;i++){s+=w[i];v+=w[i]*residual[i]*residual[i];}
    *thick=tolerance*std::sqrt(v/s);
    for(int j=0;j<3;j++){centre[j]=xyz[j]+tolerance*centre[j];values[j]*=tolerance*tolerance;}
    return 1;
}
