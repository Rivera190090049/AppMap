import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5}, permissions=['geolocation'])
        pg=await ctx.new_page()
        pg.on('pageerror', lambda e: print('PAGEERR', e))
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept('Campo dia 1')))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1200)
        await pg.screenshot(path='/home/user/shots/11_lib_empty.png')
        for fn in ['teste_utm23s.tif','teste_utm23s.pdf']:
            await pg.evaluate('''async fn=>{const b=await (await fetch(fn)).blob(); await window.__appmap.importMapFile(new File([b],fn));}''', fn)
        await pg.wait_for_timeout(500)
        await pg.click('#btn-add'); await pg.wait_for_timeout(300); await pg.click('button[type=submit]'); await pg.wait_for_timeout(300)
        await pg.click('#btn-back'); await pg.wait_for_timeout(800)
        await pg.screenshot(path='/home/user/shots/12_lib.png')
        await pg.click('.seg button[data-tab=layers]'); await pg.wait_for_timeout(300)
        await pg.click('#layer-new'); await pg.wait_for_timeout(500)
        await pg.screenshot(path='/home/user/shots/13_layers.png')
        await pg.click('.seg button[data-tab=maps]'); await pg.click('.card'); await pg.wait_for_timeout(500)
        await pg.click('#btn-add'); await pg.wait_for_timeout(300)
        print(await pg.eval_on_selector('select[name=layer]','s=>s.selectedOptions[0].text'))
        await b.close()
asyncio.run(main())
