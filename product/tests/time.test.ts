import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { wall, days, shiftDay, clock, initialSlots } from '../client/time';

test('New York spring gap and fall repeat use valid instants',()=>{
  const ny=days('2026-03-08',1,'America/New_York');
  assert.equal(ny.has('2026-03-08/120'),false);
  assert.equal(ny.has('2026-03-08/150'),false);
  assert.equal(ny.get('2026-03-08/180'),'2026-03-08T07:00:00.000Z');
  const repeated=days('2026-11-01',1,'America/New_York');
  assert.equal(repeated.get('2026-11-01/60'),'2026-11-01T05:00:00.000Z');
});

test('Switching to a quarter-hour offset preserves the original instant',()=>{
  const zone='Asia/Kathmandu';
  const iso='2026-12-14T07:30:00.000Z';
  const {day,min}=wall(Date.parse(iso),zone);
  assert.equal(min,795);
  assert.equal(days(day,1,zone,min%30).get(day+'/'+min),iso);
});

test('Generated slots satisfy the server bounds across offsets',()=>{
  for(const zone of ['Asia/Kathmandu','Australia/Eucla','America/St_Johns','UTC',
    'Pacific/Kiritimati','Pacific/Pago_Pago','Africa/Cairo','Asia/Riyadh']){
    const proposed=initialSlots(zone);
    assert.equal(proposed.length,4);
    for(const value of proposed){
      assert.equal(Date.parse(value)%900000,0);
      assert.ok(Date.parse(value)>Date.now());
    }
  }
});

test('Dates and display clock handle noon, midnight and leap days',()=>{
  assert.equal(clock(0,false),'12:00 AM');
  assert.equal(clock(720,false),'12:00 PM');
  assert.equal(clock(30,true),'00:30');
  assert.equal(shiftDay('2028-03-01',-1),'2028-02-29');
});
