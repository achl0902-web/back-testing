import datetime as dt, tempfile, unittest
from pathlib import Path
import pandas as pd
from history_quality import first,ppi_vintage,align
class HistoryQuality(unittest.TestCase):
    def test_no_early_or_stale_observation(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp);(p/'X_first.csv').write_text('date,value,realtime_start\n2020-01-03,1,2020-01-10\n2020-01-10,2,2020-01-15\n')
            idx=pd.to_datetime(['2020-01-08','2020-01-10','2020-01-14','2020-01-15','2020-05-01'])
            a,meta=first(p,'X',idx,5)
            self.assertTrue(pd.isna(a.iloc[0]));self.assertEqual(a.iloc[1],1);self.assertEqual(a.iloc[2],1);self.assertEqual(a.iloc[3],2);self.assertTrue(pd.isna(a.iloc[4]));self.assertEqual(meta['late'],1)
    def test_internal_staleness(self):
        s=pd.Series([1.,2.],index=pd.to_datetime(['2020-01-01','2020-06-01']))
        a=align(s,pd.to_datetime(['2020-01-02','2020-05-01','2020-06-01']))
        self.assertEqual(a.iloc[0],1);self.assertTrue(pd.isna(a.iloc[1]));self.assertEqual(a.iloc[2],2)
    def test_ppi_vintage_intervals(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp);(p/'PPIACO_vintages.csv').write_text('date,value,realtime_start,realtime_end\n2020-01-01,100,2020-02-10,2020-03-01\n2020-01-01,101,2020-03-02,9999-12-31\n')
            a,_=ppi_vintage(p,pd.to_datetime(['2020-02-19','2020-02-20','2020-03-01','2020-03-02']))
            self.assertTrue(pd.isna(a.iloc[0]));self.assertEqual(list(a.iloc[1:]),[100,100,101])
if __name__=='__main__':unittest.main()
