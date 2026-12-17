import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, permissions=['geolocation'], geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5})
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERR', e))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1000)
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.tif')).blob(); await window.__appmap.importMapFile(new File([b],'m.tif'));}''')
        await pg.evaluate("window.__appmap.S.settings.showLabels=true")
        # ponto a ~300 m do GPS
        await pg.evaluate("""(async()=>{const A=window.__appmap; A.S.points.push({id:'x1',name:'1.7',type:'afloramento',layer:A.S.layers[0].id,lon:-43.4865,lat:-20.4845,created:new Date().toISOString()}); A.openMap(A.S.current)})()""")
        await pg.click('#btn-follow'); await pg.wait_for_timeout(800)
        c0=await pg.evaluate("window.__appmap.lmap.getCenter()")
        await pg.evaluate("window.__appmap.lmap.setZoom(window.__appmap.lmap.getZoom()+2)"); await pg.wait_for_timeout(800)
        c1=await pg.evaluate("window.__appmap.lmap.getCenter()")
        print('center kept', abs(c0['lat']-c1['lat'])<1e-9, abs(c0['lng']-c1['lng'])<1e-9, 'follow', await pg.evaluate("window.__appmap.S.follow"))
        print('touchZoom', await pg.evaluate("window.__appmap.lmap.options.touchZoom"))
        await pg.click('.pmarker'); await pg.wait_for_timeout(300)
        print('sheet after 1st tap hidden:', await pg.evaluate("document.getElementById('sheet').hidden"), 'tip:', await pg.inner_text('.sel-tip'))
        await pg.screenshot(path='/home/user/shots/70_sel.png')
        await pg.click('.pmarker.sel'); await pg.wait_for_timeout(300)
        print('sheet after 2nd tap hidden:', await pg.evaluate("document.getElementById('sheet').hidden"))
        await b.close()
asyncio.run(main())
