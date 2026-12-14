import type {ReactNode} from 'react'
export const metadata={title:'Overlap · Find a time together',description:'Make a poll and find a time that works for everyone.',referrer:'no-referrer'}
export default function Layout({children}:{children:ReactNode}){
  return <html lang="en"><body>{children}</body></html>
}
