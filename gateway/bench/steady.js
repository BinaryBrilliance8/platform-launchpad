import http from 'k6/http';
import {check} from 'k6';
export const options = {
  vus: Number(__ENV.LANES), duration:__ENV.WINDOW,
  thresholds:{checks:['rate==1'],http_req_failed:['rate==0']},
  summaryTrendStats:['avg','med','p(95)','p(99)','max']
};
const payload=JSON.stringify({model:'auto',stream:true,messages:[{role:'user',content:'steady throughput'}]});
export default function() {
  const response=http.post(__ENV.GATEWAY_URL+'/v1/chat/completions',payload,{
    headers:{Authorization:'Bearer '+__ENV.GATEWAY_KEY,'Content-Type':'application/json'},timeout:'10s'
  });
  check(response,{'complete fixture response':r=>{
    if(r.status!==200 || !r.body.endsWith('data: [DONE]\n\n'))return false;
    let text='';
    for(const part of r.body.split('\n\n')){
      if(!part || part==='data: [DONE]')continue;
      const obj=JSON.parse(part.slice(6));
      if(obj.choices?.length)text+=obj.choices[0].delta.content;
    }
    return text==='Fixture response';
  }});
}
