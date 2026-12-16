"""Repository-local native TOML verification against a caller-pinned Komodo schema.
No downloads or external reference retrieval. Requires the caller's locked jsonschema environment.
"""
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import sys
import tomllib

from jsonschema.validators import validator_for
from referencing import Registry
from referencing.exceptions import NoSuchResource


def verify(schema_path, resource_paths):
    expected = os.environ['TOOLKIT_RESOURCE_SCHEMA_SHA256']
    if importlib.metadata.version('jsonschema') != os.environ['TOOLKIT_JSONSCHEMA_VERSION']:
        raise ValueError('JSON Schema validator version mismatch')
    raw = Path(schema_path).read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError('Resource schema digest mismatch')
    schema = json.loads(raw)
    kind = validator_for(schema, default=None)
    if kind is None or not isinstance(schema, dict) or '$schema' not in schema:
        raise ValueError('Explicit supported JSON Schema dialect required')
    kind.check_schema(schema)

    def no_external_reference(uri):
        raise NoSuchResource(ref=uri)

    validator = kind(schema, registry=Registry(retrieve=no_external_reference))
    # Core's ResourcesToml accepts the plural field names as serde aliases, but
    # the generated schema lists the singular names only. Validate both spellings.
    aliases = ('swarm', 'server', 'stack', 'deployment', 'build', 'repo', 'procedure',
               'action', 'alerter', 'builder', 'resource_sync', 'user_group', 'variable')
    properties = schema.get('properties', {})
    for path in resource_paths:
        with Path(path).open('rb') as f:
            resource = tomllib.load(f)
        for singular in aliases:
            plural = singular + 's'
            if singular in properties and plural not in properties and plural in resource:
                if singular in resource:
                    raise ValueError('Duplicate native resource collection')
                resource[singular] = resource.pop(plural)
        # The native Rust deserializer defaults missing collections and ignores unknown
        # root fields; the supplied schema likewise allows them. Reject misspelled
        # collection names in this explicit resource-file verification gate.
        if all(singular in properties for singular in aliases) and any(key not in properties for key in resource):
            raise ValueError('Unknown native resource collection')
        # Do not log actual resource values or schema errors containing configuration data.
        if not validator.is_valid(resource):
            raise ValueError('Resource schema validation failed')


if __name__ == '__main__':
    try:
        if len(sys.argv) < 3:
            raise ValueError('Expected pinned schema path and one or more explicit TOML paths')
        verify(sys.argv[1], sys.argv[2:])
    except Exception as exc:
        print(f'Native resource verification failed ({type(exc).__name__})', file=sys.stderr)
        sys.exit(1)
    print(f'Validated {len(sys.argv)-2} native resource file(s).')
