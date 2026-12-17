import asyncio, zipfile, json
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, accept_downloads=True, permissions=['geolocation'], geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5})
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERR', e))
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept('300')))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1000)
        for fn in ['teste_utm23s.tif','teste_utm23s.pdf']:
            await pg.evaluate('''async fn=>{const b=await (await fetch(fn)).blob(); await window.__appmap.importMapFile(new File([b],fn));}''', fn)
        # overlay: base = pdf; liga o tif por cima
        await pg.click('#btn-layers'); await pg.wait_for_timeout(300)
        await pg.click('[data-ov]'); await pg.wait_for_timeout(500)
        await pg.fill('[data-opa]','40'); await pg.dispatch_event('[data-opa]','input'); await pg.wait_for_timeout(300)
        await pg.screenshot(path='/home/user/shots/60_layers.png')
        await pg.click('#sheet .x'); await pg.wait_for_timeout(500)
        st=await pg.evaluate('''(()=>{const i=document.querySelector('.affine-img'); const r=i.getBoundingClientRect(); return [i.style.opacity, Math.round(r.width), Math.round(r.height)]})()''')
        print('overlay', st)
        await pg.screenshot(path='/home/user/shots/61_overlay.png')
        # foto com visada
        await pg.evaluate("window.__appmap.S.heading=127.4")
        await pg.click('.quick[data-type=afloramento]'); await pg.wait_for_timeout(300)
        async with pg.expect_file_chooser() as fc: await pg.click('#ph-cam')
        ch=await fc.value; await ch.set_files('/home/user/appmap/dist/foto.jpg'); await pg.wait_for_timeout(1200)
        async with pg.expect_file_chooser() as fc: await pg.click('#ph-gal')
        ch=await fc.value; await ch.set_files('/home/user/appmap/dist/foto.jpg'); await pg.wait_for_timeout(1500)
        print('thumbs', await pg.eval_on_selector_all('#ph-list .ph span','els=>els.map(e=>e.textContent)'))
        await pg.screenshot(path='/home/user/shots/62_photos.png')
        await pg.click('#pform button[type=submit]'); await pg.wait_for_timeout(300)
        await pg.click('#btn-back'); await pg.click('.tabbar [data-view=campo]'); await pg.click('#campo-export'); await pg.wait_for_timeout(300)
        async with pg.expect_download() as d: await pg.click('#ex-kmz')
        dl=await d.value; await dl.save_as('/tmp/f.kmz'); z=zipfile.ZipFile('/tmp/f.kmz'); print(z.namelist()); k=z.read('doc.kml').decode(); print('img in kml', 'files/1.1_F1.jpg' in k, 'visada 127' in k)
        async with pg.expect_download() as d: await pg.click('#ex-backup')
        dl=await d.value; await dl.save_as('/tmp/bk.json'); j=json.load(open('/tmp/bk.json')); print('backup photos', len(j['photos']), [x['azimuth'] for x in j['photos']])
        await b.close()
asyncio.run(main())
