import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, geolocation={'latitude':-20.15,'longitude':-43.8,'accuracy':30}, permissions=['geolocation'], is_mobile=True, has_touch=True)
        pg=await ctx.new_page()
        pg.on('pageerror', lambda e: print('PAGEERR', e))
        pg.on('dialog', lambda d: (print('DIALOG', d.message), asyncio.ensure_future(d.dismiss())))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1000)
        r=await pg.evaluate('''async()=>{const b=await (await fetch('teste_4674_u16.tif')).blob(); await window.__appmap.importMapFile(new File([b],'teste_4674_u16.tif')); const S=window.__appmap.S; return {w:S.current.w,crs:S.current.crs,pix:S.tf.toPix(-43.8,-20.15)}}''')
        print('4674', r, 'esperado ~[400,300]')
        await pg.evaluate("()=>{const S=window.__appmap.S; S.heading=45; window.__appmap.onPosition({coords:{latitude:-20.15,longitude:-43.8,accuracy:30,altitude:900},timestamp:Date.now()})}")
        await pg.click('#btn-follow'); await pg.wait_for_timeout(600)
        await pg.screenshot(path='/home/user/shots/6_u16_heading.png')
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_semcrs.tif')).blob(); window.__appmap.importMapFile(new File([b],'teste_semcrs.tif'))}''')
        await pg.wait_for_timeout(1500)
        await pg.screenshot(path='/home/user/shots/7_crs.png')
        await pg.select_option('select[name=pick]','31983'); await pg.click('#crsform button[type=submit]'); await pg.wait_for_timeout(1500)
        print('semcrs', await pg.evaluate('({crs:window.__appmap.S.current.crs, name:window.__appmap.S.current.name})'))
        await pg.click('#btn-menu'); await pg.wait_for_timeout(300); await pg.click('[data-act=maps]'); await pg.wait_for_timeout(500)
        await pg.screenshot(path='/home/user/shots/8_maps.png')
        await b.close()
asyncio.run(main())
