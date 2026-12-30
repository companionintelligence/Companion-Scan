import React from 'react'
export const imageConfigDefault = {domains:[], remotePatterns:[]}
export const ImageConfigContext = React.createContext(imageConfigDefault)
export const hasRemoteMatch = () => false
export default function LocalImage({src, alt='', width, height, fill, className, style, onError}) {
 const href = typeof src==='string' ? src : src?.src
 if (!href || !/^(?:\/(?!\/)|\.\/|blob:|data:image\/)/.test(href)) return null
 return <img src={href} alt={alt} width={width} height={height} className={className} onError={onError}
   style={fill?{position:'absolute',inset:0,width:'100%',height:'100%',...style}:style}/>
}
