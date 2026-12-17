import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, permissions=['geolocation'], geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5})
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERR', e))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1000)
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.tif')).blob(); await window.__appmap.importMapFile(new File([b],'Folha Ouro Preto.tif'));}''')
        await pg.click('.quick[data-type=afloramento]'); await pg.click('#pform button[type=submit]'); await pg.wait_for_timeout(200)
        await pg.click('#btn-follow'); await pg.wait_for_timeout(600)
        await pg.evaluate("window.__appmap.lmap.setZoom(window.__appmap.lmap.getZoom()+1)"); await pg.wait_for_timeout(600)
        print('pill', await pg.inner_text('#coordpill'))
        await pg.screenshot(path='/home/user/shots/40_map.png')
        await pg.click('#btn-measure')
        for x,y in [(100,300),(250,350),(300,550)]: await pg.mouse.click(x,y); await pg.wait_for_timeout(150)
        print('measure', await pg.inner_text('#measure-total'))
        await pg.screenshot(path='/home/user/shots/41_measure.png')
        await pg.click('#measure-done'); await pg.click('#btn-layers'); await pg.wait_for_timeout(300)
        await pg.screenshot(path='/home/user/shots/42_layers.png')
        await b.close()
asyncio.run(main())
