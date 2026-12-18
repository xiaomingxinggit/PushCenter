import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import brand from '../assets/brand.css?raw'
import logo from '../assets/LOGO.jpg?inline'

// 只允许内嵌样式和图片。标题与业务数据交给 React 转义，CSS 仅从随包模板读取。
export function renderDocument(title: string, css: string, content: ReactNode) {
  return '<!DOCTYPE html>' + renderToStaticMarkup(<html lang="zh-CN">
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width,initial-scale=1" />
      <meta name="color-scheme" content="light" />
      <meta httpEquiv="Content-Security-Policy"
        content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
      <title>{title}</title>
      <style>{brand + '\n' + css}</style>
    </head>
    <body>{content}</body>
  </html>)
}

export function BrandMark({ className }: { className: string }) {
  return <img className={className} alt="" src={logo} width="40" height="40" />
}
