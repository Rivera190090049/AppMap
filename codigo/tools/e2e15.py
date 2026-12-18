import asyncio, math, random, json
from playwright.async_api import async_playwright
random.seed(1)
# dobra com eixo 045/20: planos cujos polos estão no círculo máximo perpendicular ao eixo
def plane_from_pole(t,p): return ((t+180)%360, 90-p)
ax=[math.sin(math.radians(45))*math.cos(math.radians(20)), math.cos(math.radians(45))*math.cos(math.radians(20)), -math.sin(math.radians(20))]
# vetores perpendiculares ao eixo
import numpy as np
a=np.array(ax); u=np.cross(a,[0,0,1]); u/=np.linalg.norm(u); w=np.cross(a,u)
structs=[]
for k in range(14):
    th=math.radians(random.uniform(20,160)); v=math.cos(th)*u+math.sin(th)*w
    if v[2]>0: v=-v
    t=(math.degrees(math.atan2(v[0],v[1]))+360)%360; p=math.degrees(math.asin(-v[2]))
    dd,dip=plane_from_pole(t,p); structs.append({'id':f's{k}','kind':'sn','az':round(dd+random.uniform(-4,4))%360,'dip':max(1,round(dip+random.uniform(-4,4))),'method':'manual'})
for k in range(5): structs.append({'id':f'l{k}','kind':'ln','az':(45+random.randint(-8,8))%360,'dip':20+random.randint(-5,5),'method':'clino'})
structs.append({'id':'f1','kind':'falha','az':300,'dip':70,'method':'manual'})
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/opt/pw-browsers/chromium')
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, permissions=['geolocation'], geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5}, accept_downloads=True)
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERR', e))
        await pg.add_init_script("DeviceOrientationEvent.requestPermission=async()=>'granted'")
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1000)
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.tif')).blob(); await window.__appmap.importMapFile(new File([b],'m.tif'));}''')
        await pg.wait_for_timeout(600)
        print('info:', (await pg.inner_text('#info')).replace('\n',' | '))
        await pg.screenshot(path='/home/user/shots/95_info.png', clip={'x':0,'y':0,'width':390,'height':160})
        st=json.dumps(structs)
        await pg.evaluate(f"""(()=>{{const A=window.__appmap; A.S.points.push({{id:'x1',name:'2.4',type:'afloramento',layer:A.S.layers[0].id,lon:-43.4865,lat:-20.4845,structures:{st},lithology:'Xisto',outcrop:'Afloramento com descrição longa '.repeat(20),created:new Date().toISOString()}}); A.S.features.push({{id:'f1',geom:'polygon',ftype:'unidade',name:'Unidade 1',coords:[[-43.49,-20.49],[-43.48,-20.49],[-43.48,-20.48]],layer:A.S.layers[0].id,desc:'',lithology:'Quartzito'}},{{id:'f2',geom:'line',ftype:'falha',name:'Falha 1',coords:[[-43.49,-20.49],[-43.47,-20.47]],layer:A.S.layers[0].id,desc:'x'}}); A.renderPoints();}})()""")
        await pg.click('#btn-menu'); await pg.click('[data-act=stereo]'); await pg.wait_for_timeout(400)
        await pg.check('[data-o=density]'); await pg.wait_for_timeout(500)
        print('foot:', await pg.evaluate("[...document.querySelectorAll('#sn-svg text')].slice(-3).map(t=>t.textContent).join(' || ')"))
        await pg.screenshot(path='/home/user/shots/96_stereo.png', full_page=True)
        async with pg.expect_download() as dl: await pg.click('#sn-png')
        d=await dl.value; await d.save_as('/tmp/stereo.png')
        await pg.click('#sn-close')
        await pg.click('#btn-menu'); await pg.click('[data-act=export]')
        async with pg.expect_download() as dl: await pg.click('#ex-shp')
        d=await dl.value; await d.save_as('/tmp/shp.zip')
        await b.close()
asyncio.run(main())
