import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, permissions=['geolocation'], geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5})
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERR', e))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1200)
        await pg.screenshot(path='/home/user/shots/20_empty.png')
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.pdf')).blob(); await window.__appmap.importMapFile(new File([b],'Folha Ouro Preto.pdf'));}''')
        await pg.click('#btn-follow'); await pg.click('.quick[data-type=afloramento]'); await pg.wait_for_timeout(300)
        await pg.screenshot(path='/home/user/shots/21_form.png')
        await pg.click('#pform button[type=submit]'); await pg.wait_for_timeout(300)
        await pg.screenshot(path='/home/user/shots/22_map.png')
        await pg.click('#btn-back'); await pg.wait_for_timeout(1000)
        await pg.screenshot(path='/home/user/shots/23_lib.png')
        await b.close()
asyncio.run(main())
