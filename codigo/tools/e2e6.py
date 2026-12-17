import asyncio, pyogrio, zipfile
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, accept_downloads=True, permissions=['geolocation'], geolocation={'latitude':-20.49,'longitude':-43.495,'accuracy':5})
        pg=await ctx.new_page()
        pg.on('pageerror', lambda e: print('PAGEERR', e))
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1000)
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.tif')).blob(); await window.__appmap.importMapFile(new File([b],'mapa.tif'));}''')
        await pg.click('#btn-rec'); await pg.wait_for_timeout(300)
        # anda ~10 m por passo para nordeste, subindo e descendo
        await pg.evaluate('''()=>{const A=window.__appmap; let t=Date.now();
          for(let i=0;i<120;i++){const alt=900+40*Math.sin(i/20)+ (i%3)*1.5;
            A.onPosition({coords:{latitude:-20.49+i*0.00007,longitude:-43.495+i*0.00006,accuracy:6,altitude:alt,speed:1.2,heading:null},timestamp:t+i*8000});}}''')
        await pg.wait_for_timeout(1200)
        await pg.screenshot(path='/home/user/shots/14_rec.png')
        print('rec', await pg.evaluate('(()=>{const r=window.__appmap.S.rec; return [r.pts.length, Math.round(r.dist), Math.round(r.gain), Math.round(r.loss)]})()'))
        # recarregar no meio: deve continuar
        await pg.reload(); await pg.wait_for_timeout(1500)
        print('resumed', await pg.evaluate('(()=>{const r=window.__appmap.S.rec; return r && r.pts.length})()'))
        await pg.click('.card'); await pg.wait_for_timeout(500)
        await pg.click('#stop-rec'); await pg.wait_for_timeout(800)
        await pg.screenshot(path='/home/user/shots/15_track.png')
        for a in ['gpx','kmz']:
            async with pg.expect_download() as d: await pg.click(f'#sheet [data-a={a}]')
            dl=await d.value; path='/tmp/trk.'+a; await dl.save_as(path)
            for lay in pyogrio.list_layers(path): 
                i=pyogrio.read_info(path, layer=lay[0]); print(a, lay, i['features'])
        await b.close()
asyncio.run(main())
