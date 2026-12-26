#include <algorithm>
#include <array>
#include <cmath>
#include <limits>

// Three fixed IRLS steps on a centred patch. Householder QR solves the weighted
// system directly. A Jacobi spectrum on the small triangular factor screens
// ill-conditioning. Cases near a rank boundary are delegated to the SVD path.
namespace {
constexpr int maxRows = 64;
constexpr int maxCols = 6;
using Matrix = std::array<std::array<double, maxCols>, maxRows>;
using Vector = std::array<double, maxRows>;

double ratio(const Matrix& qr, int cols) {
    double gram[maxCols][maxCols]{};
    for(int i=0;i<cols;++i) for(int j=i;j<cols;++j) {
        for(int k=0;k<=i;++k) gram[i][j] += qr[k][i]*qr[k][j];
        gram[j][i]=gram[i][j];
    }
    for(int sweep=0;sweep<28;++sweep) {
        bool converged=true;
        for(int p=0;p<cols;++p) for(int q=p+1;q<cols;++q) {
            const double cross=gram[p][q];
            if(std::abs(cross)<=1e-15*std::sqrt(std::abs(gram[p][p]*gram[q][q]))) continue;
            converged=false;
            const double tau=(gram[q][q]-gram[p][p])/(2*cross);
            const double t=std::copysign(1.0,tau)/(std::abs(tau)+std::hypot(1.0,tau));
            const double c=1/std::sqrt(1+t*t),s=t*c;
            gram[p][p]-=t*cross;
            gram[q][q]+=t*cross;
            gram[p][q]=gram[q][p]=0;
            for(int k=0;k<cols;++k) if(k!=p && k!=q) {
                const double a=gram[k][p],b=gram[k][q];
                gram[k][p]=gram[p][k]=c*a-s*b;
                gram[k][q]=gram[q][k]=s*a+c*b;
            }
        }
        if(converged)break;
    }
    double low=gram[0][0],high=low;
    for(int j=1;j<cols;++j){low=std::min(low,gram[j][j]);high=std::max(high,gram[j][j]);}
    return high>0 ? std::sqrt(std::max(0.0,low)/high) : 0;
}
}

extern "C" __declspec(dllexport) int ray_irls(
    int rows,int cols,const double* design,const double* y,const double* base,
    double floor,double* coef,double* residual,double* robust) {
    if(cols<1||cols>maxCols||rows<cols||rows>maxRows)return -1;
    std::copy(base,base+rows,robust);
    Matrix matrix{};
    Vector rhs{},magnitudes{};
    for(int step=0;step<3;++step){
        for(int i=0;i<rows;++i){
            const double sw=std::sqrt(robust[i]);
            rhs[i]=sw*y[i];
            for(int j=0;j<cols;++j)matrix[i][j]=sw*design[i*cols+j];
        }
        for(int k=0;k<cols;++k){
            double square=0;
            for(int i=k;i<rows;++i)square+=matrix[i][k]*matrix[i][k];
            if(!(square>0))return -1;
            const double alpha=-std::copysign(std::sqrt(square),matrix[k][k]);
            const double v0=matrix[k][k]-alpha;
            const double tau=(alpha-matrix[k][k])/alpha;
            for(int i=k+1;i<rows;++i)matrix[i][k]/=v0;
            for(int j=k+1;j<cols;++j){
                double dot=matrix[k][j];
                for(int i=k+1;i<rows;++i)dot+=matrix[i][k]*matrix[i][j];
                dot*=tau;matrix[k][j]-=dot;
                for(int i=k+1;i<rows;++i)matrix[i][j]-=matrix[i][k]*dot;
            }
            double dot=rhs[k];
            for(int i=k+1;i<rows;++i)dot+=matrix[i][k]*rhs[i];
            dot*=tau;rhs[k]-=dot;
            for(int i=k+1;i<rows;++i)rhs[i]-=matrix[i][k]*dot;
            matrix[k][k]=alpha;
        }
        const double conditioning=ratio(matrix,cols);
        if(!std::isfinite(conditioning)||conditioning<0.00030001)return -1;
        for(int i=cols-1;i>=0;--i){
            double v=rhs[i];
            for(int j=i+1;j<cols;++j)v-=matrix[i][j]*coef[j];
            coef[i]=v/matrix[i][i];
        }
        for(int i=0;i<rows;++i){
            double prediction=0;
            for(int j=0;j<cols;++j)prediction+=design[i*cols+j]*coef[j];
            residual[i]=y[i]-prediction;magnitudes[i]=std::abs(residual[i]);
        }
        if(step<2){
            const int mid=rows/2;
            std::nth_element(magnitudes.begin(),magnitudes.begin()+mid,magnitudes.begin()+rows);
            double median=magnitudes[mid];
            if(!(rows%2))median=(median+*std::max_element(magnitudes.begin(),magnitudes.begin()+mid))/2;
            const double cutoff=std::max(floor,1.75*median);
            for(int i=0;i<rows;++i)robust[i]=base[i]*std::min(1.,cutoff/std::max(std::abs(residual[i]),1e-15));
        }
    }
    return 1;
}
