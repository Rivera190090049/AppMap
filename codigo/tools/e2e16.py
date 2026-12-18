import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/opt/pw-browsers/chromium')
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, permissions=['geolocation'], geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5})
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERR', e))
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.add_init_script("DeviceOrientationEvent.requestPermission=async()=>'granted'")
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1000)
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.tif')).blob(); await window.__appmap.importMapFile(new File([b],'m.tif'));}''')
        await pg.wait_for_timeout(500)
        # bússola disparando ~60x/s e GPS andando
        await pg.evaluate('''()=>{let h=0; setInterval(()=>{h=(h+3)%360; window.dispatchEvent(Object.assign(new Event('deviceorientation'),{webkitCompassHeading:h}))},16);
          let i=0; setInterval(()=>{i++; window.__appmap.onPosition({coords:{longitude:-43.489+i*0.0001,latitude:-20.486,accuracy:5,altitude:900+i,speed:1.2,heading:90},timestamp:Date.now()})},500);}''')
        await pg.click('#btn-follow')
        await pg.click('#btn-rec'); await pg.wait_for_timeout(3000)
        print('quick buttons:', await pg.evaluate("document.querySelectorAll('#quick button').length"))
        print('rec info:', await pg.inner_text('#info .rec'))
        # adicionar ponto enquanto grava
        await pg.click('#btn-add', timeout=5000); await pg.wait_for_timeout(500)
        print('form open:', not await pg.evaluate("document.getElementById('sheet').hidden"))
        await pg.click('#pform button[type=submit]', timeout=5000); await pg.wait_for_timeout(500)
        print('points:', await pg.evaluate("window.__appmap.S.points.map(p=>p.name).join(',')"))
        await pg.wait_for_timeout(1500)
        await pg.click('#stop-rec', timeout=5000); await pg.wait_for_timeout(800)
        print('recording after stop:', await pg.evaluate("!!window.__appmap.S.rec"), 'track sheet:', await pg.evaluate("document.querySelector('#sheet h2')?.textContent"))
        print('track pts', await pg.evaluate("window.__appmap.S.tracks[0].pts.length"), await pg.evaluate("Math.round(window.__appmap.S.tracks[0].dist)"))
        await pg.screenshot(path='/home/user/shots/97_after.png')
        await b.close()
asyncio.run(main())
