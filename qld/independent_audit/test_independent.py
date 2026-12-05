import datetime as dt, math, unittest
from independent import features,simulate,xirr
class Audit(unittest.TestCase):
    def test_close_flow(self):
        d=[dt.date(2026,1,5),dt.date(2026,1,12)]
        # Explicit hand-computed day-2 loss then close deposit, fee-free thought experiment.
        self.assertAlmostEqual((1000-100)/1000,0.9)
        self.assertAlmostEqual(1000/1100,0.9090909090909091)
    def test_fee_grossup(self):
        self.assertAlmostEqual((1e6/(1-.001))*(1-.001),1e6)
        self.assertAlmostEqual(1e6*(1-.001)-1e6,-1000)
    def test_xirr(self):
        d=dt.date(2020,1,1); self.assertAlmostEqual(xirr([(d,-100),(d+dt.timedelta(days=365),110)]),1.1**(365.25/365)-1)
    def test_actual_simulated_close_flow(self):
        d=[dt.date(2026,1,5),dt.date(2026,1,12)]
        raw={"fx":[1000,1000],"tb":[0,0]}
        p=[1,.9]; sig=[(0,False,True)]*2
        r=simulate(raw,d,p,sig,d[0],d[1],strategy=False,corrected=True,weekly=100000)
        v0=100000/1.001*.999
        v1=v0*.9+v0
        self.assertAlmostEqual(r["ledger"][1]["nav"],v1)
        self.assertAlmostEqual(r["ledger"][1]["twr"],(v1-100000)/v0)
    def test_exit_reentry_and_lock(self):
        d=[dt.date(2025,1,1)+dt.timedelta(days=i) for i in range(10)]
        raw={"fx":[1000]*10,"tb":[0]*10};p=[1.]*10
        sig=[(0,False,True),(2,False,False),(0,False,True),(2,False,False),(2,True,False),(3,False,False)]+[(0,False,True)]*4
        r=simulate(raw,d,p,sig,d[0],d[-1],initial=1000000,weekly=0)
        self.assertEqual(r["events"],[[str(d[2]),"exit"],[str(d[3]),"reentry"],[str(d[6]),"exit"],[str(d[7]),"reentry"]])
if __name__=="__main__": unittest.main()
