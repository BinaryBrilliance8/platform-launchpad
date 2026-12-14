"""After sending traffic to Compose, check a scrape and the provisioned dashboard."""
import json
from time import monotonic, sleep
from urllib.parse import urlencode
from urllib.request import urlopen

def read(url):
    with urlopen(url,timeout=3) as response:
        return json.load(response)

def verify():
    query=urlencode(dict(query='gateway_requests_total{job="inference",status="200"}'))
    samples=read('http://127.0.0.1:9096/api/v1/query?'+query)['data']['result']
    if not any(float(sample['value'][1])>0 for sample in samples):
        raise RuntimeError("no successful requests scraped")
    dashboard=read('http://127.0.0.1:3006/api/dashboards/uid/inference')['dashboard']
    if len(dashboard['panels'])!=6:
        raise RuntimeError("dashboard incomplete")
    datasource=read('http://127.0.0.1:3006/api/datasources/uid/inference')
    if datasource['type']!='prometheus' or datasource['url'].rstrip('/')!='http://prometheus:9090':
        raise RuntimeError('incorrect provisioned data source')

if __name__=='__main__':
    deadline=monotonic()+45
    while True:
        try:
            verify()
            print('Prometheus scraped gateway HTTP 200s. Grafana has six panels and a Prometheus source.')
            break
        except (OSError,ValueError,KeyError,RuntimeError):
            if monotonic()>deadline:
                raise
            sleep(2)
