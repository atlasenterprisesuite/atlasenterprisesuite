#!/usr/bin/env python3
"""Offline regression harness for the canonical network verifier. No network calls."""
import os, pathlib, subprocess, sys, tempfile, unittest
TARGET = pathlib.Path(sys.argv.pop(1)).resolve()
class Regression(unittest.TestCase):
    def run_probe(self, mode='ok', link='wifi'):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp); bin_dir=root/'bin'; bin_dir.mkdir(); out=root/'evidence.txt'
            stubs={'getent':'exit 0', 'openssl':'''if [[ "$1" == s_client ]]; then echo 'Verify return code: 0 (ok)'; else echo 'issuer=fixture'; fi''', 'curl':'''if [[ "$1" == -fsSL ]]; then printf '{}' > "${@: -1}"; exit 0; fi
if [[ "$ATLAS_FIXTURE" == malformed ]]; then printf '200|bad|0.2|0.3|0.4'; exit 0; fi
code=200
if [[ "$ATLAS_FIXTURE" == origin403 && "${@: -1}" == https://ws.chatgpt.com/ ]]; then code=403; fi
if [[ "$ATLAS_FIXTURE" == http500 ]]; then code=500; fi
if [[ "$*" == *time_namelookup* ]]; then printf '%s|0.1|0.2|0.3|0.4' "$code"; else printf '%s' "$code"; fi
if [[ "$ATLAS_FIXTURE" == timeout ]]; then exit 28; fi
exit 0'''}
            for name, content in stubs.items():
                p=bin_dir/name; p.write_text('#!/bin/bash\n'+content+'\n'); p.chmod(0o755)
            env=dict(os.environ,PATH=str(bin_dir)+os.pathsep+os.environ['PATH'], ATLAS_FIXTURE=mode, ATLAS_NETWORK_LINK=link)
            result=subprocess.run(['bash',str(TARGET),str(out)],env=env,capture_output=True,text=True,timeout=10)
            return result.returncode, out.read_text() if out.exists() else ''
    def test_curl_failure_with_http_200(self):
        status, log=self.run_probe('timeout'); self.assertEqual(status,1); self.assertIn('curl exit 28',log); self.assertNotIn('PASS | https:chatgpt',log)
    def test_timing_and_wifi_label(self):
        status, log=self.run_probe(); self.assertEqual(status,0); self.assertIn('link_reported=wifi',log); self.assertEqual(log.count('TIMING | '),4); self.assertIn('unverified=5',log)
    def test_usb_label_not_verified(self):
        status, log=self.run_probe(link='usb'); self.assertEqual(status,0); self.assertIn('link_reported=usb (operator label; physical route not verified)',log)
    def test_invalid_label(self):
        status, log=self.run_probe(link='bad'); self.assertEqual(status,2); self.assertEqual(log,'')
    def test_malformed(self):
        status, log=self.run_probe('malformed'); self.assertEqual(status,1); self.assertIn('invalid HTTP timing evidence',log)
    def test_origin_403_is_not_functional_success(self):
        status, log=self.run_probe('origin403'); self.assertEqual(status,0); self.assertIn('origin reachable; HTTP 403 (functional transaction not implied)',log)
    def test_http_500(self):
        status, log=self.run_probe('http500'); self.assertEqual(status,1); self.assertIn('FAIL | https:chatgpt | HTTP 500',log)
if __name__=='__main__': unittest.main(verbosity=2)
