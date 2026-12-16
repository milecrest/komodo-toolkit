import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

VERIFY = Path(__file__).with_name('verify-resource-schema.py')


class ResourceSchemaVerifier(unittest.TestCase):
    def test_exact_schema_and_digest_and_no_external_references(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            schema_path, data_path = root / 'schema.json', root / 'data.toml'
            schema = {'$schema': 'https://json-schema.org/draft/2020-12/schema', 'type': 'object', 'required': ['variable'], 'properties': {'variable': {'type': 'array', 'items': {'$ref': '#/$defs/variable'}}}, 'additionalProperties': False, '$defs': {'variable': {'type': 'object', 'required': ['name', 'value', 'is_secret'], 'properties': {'name': {'type': 'string'}, 'value': {'type': 'string'}, 'is_secret': {'const': False}}, 'additionalProperties': False}}}
            schema_path.write_text(json.dumps(schema))
            env = {**os.environ, 'TOOLKIT_RESOURCE_SCHEMA_SHA256': hashlib.sha256(schema_path.read_bytes()).hexdigest(), 'TOOLKIT_JSONSCHEMA_VERSION': importlib.metadata.version('jsonschema')}
            def run(**overrides):
                return subprocess.run([sys.executable, str(VERIFY), str(schema_path), str(data_path)], env={**env, **overrides}, capture_output=True, timeout=15)
            data_path.write_text('[[variable]]\nname="test"\nvalue="{}"\nis_secret=false\n')
            self.assertEqual(run().returncode, 0)
            self.assertNotEqual(run(TOOLKIT_RESOURCE_SCHEMA_SHA256='0'*64).returncode, 0)
            self.assertNotEqual(run(TOOLKIT_JSONSCHEMA_VERSION='0.0.0').returncode, 0)
            data_path.write_text('[[variable]]\nname="test"\nvalue="{}"\nis_secret=true\n')
            self.assertNotEqual(run().returncode, 0)
            schema_path.write_text(json.dumps({'$schema': schema['$schema'], '$ref': 'file:///not-a-local-schema.json'}))
            self.assertNotEqual(run(TOOLKIT_RESOURCE_SCHEMA_SHA256=hashlib.sha256(schema_path.read_bytes()).hexdigest()).returncode, 0)


if __name__ == '__main__':
    unittest.main()
