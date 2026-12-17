import asyncio, math, io
from PIL import Image, ImageDraw
from playwright.async_api import async_playwright
LAT,LON=-20.486,-43.489
def tile(z,lat,lon):
    n=2**z; x=int((lon+180)/360*n); y=int((1-math.log(math.tan(math.radians(lat))+1/math.cos(math.radians(lat)))/math.pi)/2*n); return x,y
reqs=[]
def png(txt):
    im=Image.new('RGB',(256,256),(60,90,60)); d=ImageDraw.Draw(im); d.rectangle([0,0,255,255],outline=(255,255,0)); d.text((10,10),txt,fill='white'); b=io.BytesIO(); im.save(b,'PNG'); return b.getvalue()
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, permissions=['geolocation'], geolocation={'latitude':LAT,'longitude':LON,'accuracy':5}, service_workers='block')
        async def h(route):
            u=route.request.url; reqs.append(u); parts=u.split('/')
            await route.fulfill(body=png('/'.join(parts[-3:])), content_type='image/png', headers={'Access-Control-Allow-Origin':'*'})
        await ctx.route('**/server.arcgisonline.com/**', h)
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERR', e))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1500)
        await pg.click('#lib-add'); await pg.click('[data-a=online]'); await pg.click('[data-src=esri-labels]'); await pg.wait_for_timeout(1500)
        await pg.click('.quick[data-type=afloramento]'); await pg.click('#pform button[type=submit]'); await pg.wait_for_timeout(300)
        await pg.click('#btn-follow'); await pg.wait_for_timeout(1500)
        z=await pg.evaluate('window.__appmap.lmap.getZoom()')
        print('zoom', z, 'expected tile', tile(int(z),LAT,LON))
        imgs=[u for u in reqs if 'World_Imagery' in u]
        print(len(imgs), 'img tiles; sample', imgs[-1].split('tile/')[1])
        zz=int(z); ex,ey=tile(zz,LAT,LON)
        print('expected requested:', any(u.endswith(f'/{zz}/{ey}/{ex}') for u in imgs))
        print('pill', await pg.inner_text('#coordpill'), 'scale', await pg.inner_text('#scale'))
        await pg.screenshot(path='/home/user/shots/50_online.png')
        await b.close()
asyncio.run(main())
