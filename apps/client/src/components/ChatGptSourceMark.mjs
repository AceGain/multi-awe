import { OpenAI } from '@lobehub/icons'
import { createElement } from 'react'

// Share the SVG between the interface and the Windows ICO generator.
export default function ChatGptSourceMark({ size }) {
  return createElement('svg',
    { width: size, height: size, viewBox: '0 0 24 24', xmlns: 'http://www.w3.org/2000/svg' },
    createElement('rect', { width: 24, height: 24, rx: 5, fill: '#fff' }),
    createElement(OpenAI, { x: 3, y: 3, size: 18, fill: '#000' }),
  )
}
