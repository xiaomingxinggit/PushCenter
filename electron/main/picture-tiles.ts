import { createRequire } from 'node:module'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createDeflate } from 'node:zlib'

type Clip = { x:number; y:number; width:number; height:number }
type Snapshot = (clip:Clip) => Promise<Buffer>
const signature = Buffer.from('89504e470d0a1a0a','hex')
const maxTileSide = 8192
const maxBandPixels = 16_000_000

function checkSize(data:Buffer, width:number, height:number) {
  if (data.length < 33 || !data.subarray(0,8).equals(signature) ||
      data.readUInt32BE(16)!==width || data.readUInt32BE(20)!==height) {
    throw new Error('图片生成不完整，请重新导出。')
  }
}

function chunk(name:string, bytes:Buffer) {
  const block=Buffer.allocUnsafe(12+bytes.length)
  block.writeUInt32BE(bytes.length,0)
  block.write(name,4,4,'ascii')
  bytes.copy(block,8)
  block.writeUInt32BE(crc32(block.subarray(4,-4)),8+bytes.length)
  return block
}

// 大幅月报在 4 倍时可能宽逾 1.7 万像素或高逾 2 万像素。只裁剪同一文档的截图区域，
// 不改变布局宽度或缩放倍率。每次只合并一条横带，避免在主进程创建整张 RGBA 位图。
export async function capturePicture(width:number, height:number, scale:number, snapshot:Snapshot) {
  const w=width*scale, h=height*scale
  if (width===440 || Math.max(w,h)<=maxTileSide) {
    const png=await snapshot({x:0,y:0,width,height})
    checkSize(png,w,h)
    if (png.length<1000) throw new Error('图片生成不完整，请重新导出。')
    return png
  }

  // 项目已锁定的 Playwright 导出 PNG 解码器，统一输出 RGBA8。
  const {PNG}=createRequire(import.meta.url)('playwright-core/lib/utilsBundle') as {
    PNG:{sync:{read:(input:Buffer)=>{data:Buffer}}}
  }
  const tileWidth=Math.ceil(width/Math.ceil(w/maxTileSide))
  const bandHeight=Math.floor(maxBandPixels/(w*scale))
  const stride=1+4*w
  async function* bands() {
    for(let y=0;y<height;y+=bandHeight) {
      const rows=Math.min(bandHeight,height-y)
      // 每条扫描线首字节为 PNG 过滤器 0，后接不缩放的像素。
      const band=Buffer.alloc(stride*rows*scale)
      for(let x=0;x<width;x+=tileWidth) {
        const cols=Math.min(tileWidth,width-x)
        const tile=await snapshot({x,y,width:cols,height:rows})
        checkSize(tile,cols*scale,rows*scale)
        const pixels=PNG.sync.read(tile).data
        const bytes=cols*scale*4
        for(let i=0;i<rows*scale;i++) {
          pixels.copy(band,i*stride+1+x*scale*4,i*bytes,(i+1)*bytes)
        }
      }
      yield band
    }
  }
  const header=Buffer.alloc(13)
  header.writeUInt32BE(w,0)
  header.writeUInt32BE(h,4)
  header[8]=8
  header[9]=6
  const output=[signature,chunk('IHDR',header)]
  await pipeline(bands(),createDeflate({chunkSize:64*1024}),new Writable({
    write(data:Buffer,_encoding,done) {
      output.push(chunk('IDAT',data))
      done()
    },
  }))
  output.push(chunk('IEND',Buffer.alloc(0)))
  return Buffer.concat(output)
}
