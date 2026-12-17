import asyncio, sys
from playwright.async_api import async_playwright
LON,LAT=-43.4897817760295,-20.486089187394185
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, geolocation={'latitude':LAT+0.001,'longitude':LON+0.001,'accuracy':8}, permissions=['geolocation'], is_mobile=True, has_touch=True)
        pg=await ctx.new_page()
        pg.on('console', lambda m: print('CONSOLE', m.type, m.text))
        pg.on('pageerror', lambda e: print('PAGEERR', e))
        pg.on('dialog', lambda d: (print('DIALOG', d.message), asyncio.ensure_future(d.dismiss())))
        await pg.goto('http://localhost:8765/')
        await pg.wait_for_timeout(1500)
        await pg.screenshot(path='/home/user/shots/0_empty.png')
        for fn in ['teste_utm23s.tif','teste_utm23s.pdf']:
            r=await pg.evaluate('''async fn=>{const b=await (await fetch(fn)).blob(); await window.__appmap.importMapFile(new File([b],fn)); const S=window.__appmap.S; return {w:S.current.w,h:S.current.h,crs:S.current.crs,pix:S.tf.toPix(%f,%f),mpp:S.tf.mPerPx, back:S.tf.toLonLat(S.current.w/2,S.current.h/2)}}'''%(LON,LAT), fn)
            print(fn, r)
            await pg.wait_for_timeout(800)
            await pg.screenshot(path=f'/home/user/shots/1_{fn}.png')
        # Ponto pelo GPS
        await pg.click('#btn-follow'); await pg.wait_for_timeout(800)
        await pg.click('#btn-add'); await pg.wait_for_timeout(500)
        await pg.click('#use-template'); 
        await pg.fill('textarea[name=outcrop]','Quartzito com foliação marcante')
        await pg.screenshot(path='/home/user/shots/2_form.png')
        await pg.click('button[type=submit]'); await pg.wait_for_timeout(800)
        await pg.screenshot(path='/home/user/shots/3_point.png')
        await pg.click('#btn-points'); await pg.wait_for_timeout(500)
        await pg.screenshot(path='/home/user/shots/4_list.png')
        print(await pg.evaluate('JSON.stringify(window.__appmap.S.points)'))
        # reload persistence + SW
        await pg.reload(); await pg.wait_for_timeout(2000)
        print('after reload', await pg.evaluate('({maps:window.__appmap.S.maps.length, pts:window.__appmap.S.points.length, sw: !!navigator.serviceWorker.controller})'))
        await pg.screenshot(path='/home/user/shots/5_reload.png')
        await b.close()
asyncio.run(main())
