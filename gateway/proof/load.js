import http from 'k6/http';
import {check} from 'k6';
export const options = {
  scenarios:{ramp:{executor:'ramping-vus',startVUs:1,
    stages:[{duration:'4s',target:8},{duration:'6s',target:24},{duration:'4s',target:0}],
    gracefulRampDown:'3s'}},
  thresholds:{checks:['rate==1'],http_req_failed:['rate==0']},
  summaryTrendStats:['avg','med','p(95)','p(99)','max'],
};
export default function() {
  const response=http.post(__ENV.GATEWAY_URL+'/v1/chat/completions',JSON.stringify({
    model:'auto',stream:true,messages:[{role:'user',content:'k6 stream'}]}),
    {headers:{'Authorization':'Bearer '+__ENV.GATEWAY_KEY,'Content-Type':'application/json'},timeout:'10s'});
  check(response,{'stream completed':r=>r.status===200 && r.body.endsWith('data: [DONE]\n\n')});
}
