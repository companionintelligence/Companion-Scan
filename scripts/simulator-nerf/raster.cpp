// Near-clipped, double-sided metric z-buffer. Camera coordinates have +Z forward and +Y down.
#include <algorithm>
#include <cmath>
struct P {float x,y,z;};
extern "C" void raster(int w,int h,float fx,float fy,float cx,float cy,
                       int count,const P* triangles,float* zbuf) {
  constexpr float near=.08f;
  auto project=[&](P v){return P{fx*v.x/v.z+cx-.5f,fy*v.y/v.z+cy-.5f,1.f/v.z};};
  auto draw=[&](P a,P b,P c){
    a=project(a);b=project(b);c=project(c);
    float det=(b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y);
    if (std::abs(det)<1e-8f)return;
    int xl=std::max(0,int(std::ceil(std::min({a.x,b.x,c.x}))));
    int xr=std::min(w-1,int(std::floor(std::max({a.x,b.x,c.x}))));
    int yt=std::max(0,int(std::ceil(std::min({a.y,b.y,c.y}))));
    int yb=std::min(h-1,int(std::floor(std::max({a.y,b.y,c.y}))));
    for(int y=yt;y<=yb;y++)for(int x=xl;x<=xr;x++){
      float u=((x-a.x)*(c.y-a.y)-(y-a.y)*(c.x-a.x))/det;
      float v=((b.x-a.x)*(y-a.y)-(b.y-a.y)*(x-a.x))/det;
      if(u<0||v<0||u+v>1)continue;
      float z=1.f/((1-u-v)*a.z+u*b.z+v*c.z);
      zbuf[y*w+x]=std::min(zbuf[y*w+x],z);
    }
  };
  for(int t=0;t<count;t++){
    const P* tri=triangles+3*t;
    P clipped[6];int n=0;
    for(int i=0;i<3;i++){
      P a=tri[i],b=tri[(i+1)%3];
      if(a.z>=near)clipped[n++]=a;
      if((a.z<near)!=(b.z<near)){
        float u=(near-a.z)/(b.z-a.z);
        clipped[n++]={a.x+u*(b.x-a.x),a.y+u*(b.y-a.y),near};
      }
    }
    for(int i=2;i<n;i++)draw(clipped[0],clipped[i-1],clipped[i]);
  }
}
