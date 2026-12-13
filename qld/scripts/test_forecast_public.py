import unittest
from forecast_public import public_forecast

class PublicForecastTest(unittest.TestCase):
    def test_producer_contract_preserves_display_and_shadow_dates(self):
        gates={'model':'fsim-2.1','method':'first-gate-fulfillment-v1','items':{'votes':{'p':5,'date':'2026-12-11'}}}
        row={'k':'regime','p':10,'date':'2026-12-18','tradeDate':'2026-12-21','cdf':[.2,.5,.8]}
        f=dict(date='2026-12-04',H=60,ck=[5,10,20],nmc=5000,vxn=23,trend=None,events=[],
               model='fsim-2.1',items=[row],reentryGates=gates,shadow=dict(model='fsim-3.0-m3',method='M3',grid={},
               items=[dict(row,mix={'w':.5})],reentryGates=dict(gates,model='fsim-3.0-m3')))
        out=public_forecast(f)
        self.assertEqual(out['items'],[row])
        self.assertEqual(out['reentryGates'],gates)
        self.assertEqual(out['shadow']['items'][0]['tradeDate'],'2026-12-21')
        self.assertEqual(out['shadow']['reentryGates']['model'],'fsim-3.0-m3')
        self.assertFalse(out['shadow']['display'])
        self.assertNotIn('mix',out['items'][0])
        f.update(model='fsim-3.0-m3', items=f['shadow']['items'], reentryGates=f['shadow']['reentryGates'],
                 display={'model':'fsim-3.0-m3'}, legacy={'model':'fsim-2.1','items':[row],'reentryGates':gates})
        f['shadow']['display']=True
        promoted=public_forecast(f)
        self.assertEqual(promoted['items'][0]['mix'],{'w':.5})
        self.assertEqual(promoted['legacy']['items'],[row])
        self.assertTrue(promoted['shadow']['display'])
        self.assertEqual(promoted['reentryGates']['model'],'fsim-3.0-m3')
        del f['shadow']; del f['reentryGates']
        self.assertIsNone(public_forecast(f)['reentryGates'])

if __name__ == '__main__': unittest.main()
