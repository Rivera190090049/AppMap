import asyncio, json, base64, io, zipfile
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, permissions=['geolocation'], geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5})
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERR', e)); pg.on('console', lambda m: print('CONSOLE', m.text) if m.type=='error' else None)
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1000)
        await pg.evaluate("DeviceOrientationEvent.requestPermission=async()=>'granted'")
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.tif')).blob(); await window.__appmap.importMapFile(new File([b],'m.tif'));}''')
        await pg.wait_for_timeout(800)
        # novo ponto pelo botão
        await pg.click('#btn-add'); await pg.wait_for_timeout(400)
        # medida digitada
        await pg.select_option('#st-kind','sn'); await pg.fill('#st-val','120/35'); await pg.fill('#st-notes','milonítica'); await pg.click('#st-add')
        await pg.select_option('#st-kind','falha'); await pg.fill('#st-val','300 70'); await pg.click('#st-add')
        # clinômetro: linha
        await pg.select_option('#st-kind','ln'); await pg.click('#st-clino'); await pg.wait_for_timeout(300)
        # simula iOS: heading 0 com celular plano, depois inclina topo para baixo 20° apontado para leste (alpha=270)
        await pg.evaluate('''()=>{const f=window.__appmap.onClinoOrientation; for(let i=0;i<10;i++) f({alpha:50,beta:1,gamma:0,webkitCompassHeading:0});}''')
        # offset = 360-0-50 = 310 -> alpha_abs = alpha+310. queremos topo p/ leste (alpha_abs=270) => alpha = 320
        await pg.wait_for_timeout(1300)
        await pg.evaluate('''()=>{const f=window.__appmap.onClinoOrientation; for(let i=0;i<15;i++) f({alpha:320,beta:-20,gamma:0,webkitCompassHeading:90});}''')
        await pg.wait_for_timeout(200)
        print('clino read', await pg.inner_text('#cl-read'), '|', await pg.inner_text('#cl-sub'), '|', await pg.inner_text('#cl-state'))
        await pg.screenshot(path='/home/user/shots/80_clino.png')
        await pg.click('#cl-save'); await pg.wait_for_timeout(200)
        await pg.select_option('#cl-kind','sn'); await pg.wait_for_timeout(1300)
        # plano íngreme (celular quase vertical, rumo da bússola não confiável): verso na parede que mergulha 70 para leste
        # topo do celular para o norte... alpha_abs=0 -> alpha raw = 50; gamma=70 (lado direito para baixo)
        await pg.evaluate('''()=>{const f=window.__appmap.onClinoOrientation; for(let i=0;i<15;i++) f({alpha:50,beta:0,gamma:70,webkitCompassHeading:200});}''')
        await pg.wait_for_timeout(200)
        print('clino plane', await pg.inner_text('#cl-read'), '|', await pg.inner_text('#cl-sub'))
        await pg.click('#cl-save'); await pg.wait_for_timeout(200)
        await pg.click('#cl-close')
        print('list:', (await pg.inner_text('#st-list')).replace('\n',' | '))
        await pg.screenshot(path='/home/user/shots/81_form.png', full_page=False)
        await pg.click('#pform button[type=submit]'); await pg.wait_for_timeout(500)
        print('structures saved', await pg.evaluate("JSON.stringify(window.__appmap.S.points[0].structures.map(s=>[s.kind,s.az,s.dip,s.method]))"))
        print('symbols', await pg.evaluate("document.querySelectorAll('.stsym').length"))
        await pg.screenshot(path='/home/user/shots/82_symbol.png')
        # desenho de linha por toques no mapa
        await pg.click('#btn-draw'); await pg.wait_for_timeout(300)
        await pg.click('[data-g=line]'); await pg.wait_for_timeout(200)
        for x,y in [(100,350),(200,420),(300,380)]:
            await pg.mouse.click(x,y); await pg.wait_for_timeout(150)
            print('n', await pg.evaluate("window.__appmap.S.draw.coords.length"), await pg.evaluate(f"document.elementFromPoint({x},{y}).className+' '+document.elementFromPoint({x},{y}).id"))
        print('drawbar', await pg.inner_text('#draw-total'))
        await pg.click('#draw-gps')
        await pg.screenshot(path='/home/user/shots/83_drawing.png')
        await pg.click('#draw-done'); await pg.wait_for_timeout(300)
        await pg.select_option('#fform select[name=ftype]','falha')
        print('name after type change', await pg.input_value('#fform input[name=name]'))
        await pg.click('#fform button[type=submit]'); await pg.wait_for_timeout(300)
        # polígono
        await pg.click('#btn-draw'); await pg.click('[data-g=polygon]'); await pg.wait_for_timeout(200)
        for x,y in [(120,500),(260,480),(280,600),(140,620)]:
            print('at', x,y, await pg.evaluate(f"(e=>e.tagName+' '+e.id+' '+(e.getAttribute('class')||''))(document.elementFromPoint({x},{y}))"))
            await pg.mouse.click(x,y); await pg.wait_for_timeout(120)
        await pg.click('#draw-done'); await pg.wait_for_timeout(300)
        await pg.fill('#fform input[name=lithology]','Quartzito')
        await pg.click('#fform button[type=submit]'); await pg.wait_for_timeout(300)
        print('features', await pg.evaluate("JSON.stringify(window.__appmap.S.features.map(f=>[f.name,f.ftype,f.geom,f.coords.length]))"))
        await pg.screenshot(path='/home/user/shots/84_features.png')
        # selecionar feição: 1º toque seleciona, 2º abre
        await pg.mouse.click(210,550); await pg.wait_for_timeout(200)
        print('selF', await pg.evaluate("window.__appmap.S.selectedF!=null"), 'sheet hidden', await pg.evaluate("document.getElementById('sheet').hidden"))
        await pg.screenshot(path='/home/user/shots/85_selF.png')
        await pg.mouse.click(210,550); await pg.wait_for_timeout(200)
        print('sheet after 2nd', await pg.evaluate("document.getElementById('sheet').hidden"), await pg.evaluate("document.querySelector('#fform .coords')?.textContent"))
        await pg.click('#sheet [data-close]')
        await pg.evaluate("window.__appmap.lmap.setZoom(window.__appmap.lmap.getZoom()+3)"); await pg.wait_for_timeout(500)
        await pg.screenshot(path='/home/user/shots/86_symbol_zoom.png')
        # exportações: intercepta shareOrDownload via link de download
        for bid, fn in [('ex-kmz','out.kmz'),('ex-xlsx','out.xlsx'),('ex-geojson','out.geojson'),('ex-backup','backup.json')]:
            await pg.evaluate("document.querySelector('#bottombar')")
            await pg.evaluate("window.__appmap.S&&0")
            await pg.click('#btn-menu'); await pg.click('[data-act=export]')
            async with pg.expect_download() as dl:
                await pg.click('#'+bid)
            d=await dl.value; await d.save_as('/tmp/'+fn)
            await pg.click('#sheet [data-close]') if await pg.evaluate("!document.getElementById('sheet').hidden") else None
        await b.close()
asyncio.run(main())
