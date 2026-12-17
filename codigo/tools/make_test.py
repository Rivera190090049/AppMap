import numpy as np, rasterio, rasterio.shutil
from rasterio.transform import from_origin
from PIL import Image, ImageDraw
W,H=3000,2400; res=5.0
x0,y0=650000.0, 7740000.0   # UTM 23S perto de Ouro Preto
im=Image.new('RGB',(W,H),(245,240,220)); d=ImageDraw.Draw(im)
for i in range(0,W,200): d.line([(i,0),(i,H)],fill=(150,150,200),width=2)
for j in range(0,H,200): d.line([(0,j),(W,j)],fill=(150,150,200),width=2)
for i in range(0,W,200):
    for j in range(0,H,200):
        d.text((i+4,j+4),f"{int(x0+i*res)}E\n{int(y0-j*res)}N",fill=(60,60,60))
d.ellipse([1400,1100,1600,1300],outline=(200,0,0),width=6)
a=np.array(im).transpose(2,0,1)
prof=dict(driver='GTiff',width=W,height=H,count=3,dtype='uint8',crs='EPSG:31983',transform=from_origin(x0,y0,res,res),compress='lzw',tiled=True)
with rasterio.open('teste_utm23s.tif','w',**prof) as ds:
    ds.write(a); ds.build_overviews([2,4,8])
with rasterio.open('teste_utm23s.tif') as src:
    p=src.profile.copy(); p.update(driver='PDF'); p.pop('compress',None); p.pop('tiled',None); p.pop('blockxsize',None); p.pop('blockysize',None); p.pop('interleave',None)
    rasterio.shutil.copy(src,'teste_utm23s.pdf',driver='PDF',DPI=150)
# Pixel central (1500,1200) em lon/lat:
from rasterio.warp import transform
print(transform('EPSG:31983','EPSG:4326',[x0+1500*res],[y0-1200*res]))
# Extra: banda única uint16 em SIRGAS geográficas; e TIFF sem CRS
arr=(np.indices((600,800)).sum(0)*40).astype('uint16')[None]
with rasterio.open('teste_4674_u16.tif','w',driver='GTiff',width=800,height=600,count=1,dtype='uint16',crs='EPSG:4674',transform=from_origin(-44.0,-20.0,0.0005,0.0005)) as ds: ds.write(arr)
with rasterio.open('teste_semcrs.tif','w',driver='GTiff',width=800,height=600,count=1,dtype='uint16',transform=from_origin(650000,7740000,5,5)) as ds: ds.write(arr)
