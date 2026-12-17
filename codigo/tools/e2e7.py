import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, permissions=['geolocation'], geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5})
        pg=await ctx.new_page()
        pg.on('pageerror', lambda e: print('PAGEERR', e))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1000)
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.tif')).blob(); await window.__appmap.importMapFile(new File([b],'mapa.tif'));}''')
        await pg.click('#btn-menu'); await pg.click('[data-act=settings]')
        await pg.select_option('select[name=naming]','dia')
        y=await pg.evaluate("(()=>{const d=new Date(); d.setDate(d.getDate()-1); return d.toLocaleDateString('sv-SE')})()")
        await pg.fill('input[name=startDate]', y); await pg.dispatch_event('input[name=startDate]','change')
        await pg.screenshot(path='/home/user/shots/16_settings.png')
        await pg.click('#sform button[type=submit]'); await pg.wait_for_timeout(300)
        names=[]
        for t in ['afloramento','afloramento','amostra','afloramento','amostra']:
            await pg.click('#btn-add'); await pg.wait_for_timeout(200)
            await pg.select_option('select[name=type]', t)
            names.append((t, await pg.input_value('input[name=name]')))
            await pg.click('#pform button[type=submit]'); await pg.wait_for_timeout(200)
        print(names)
        await b.close()
asyncio.run(main())
