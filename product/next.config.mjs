export default {
  output:'standalone', poweredByHeader:false,
  serverExternalPackages:['pg','redis'],
  async headers(){return [{source:'/:path*',headers:[
    {key:'Referrer-Policy',value:'no-referrer'},
    {key:'X-Content-Type-Options',value:'nosniff'},
    {key:'X-Frame-Options',value:'DENY'}
  ]}]}
}
