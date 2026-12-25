"""A pytest plugin, loaded by flakes.py: runs chosen tests in a chosen order. Needs nothing installed."""

import os
import random

import pytest


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(items):
    only, seed, record = (os.environ.get(k) for k in ('LITMUS_ONLY', 'LITMUS_SEED', 'LITMUS_RECORD'))
    if only:
        by_id = {i.nodeid: i for i in items}
        items[:] = [by_id[n] for n in only.split('\n') if n in by_id]
    elif seed:
        random.Random(int(seed)).shuffle(items)
    if record:
        with open(record, 'w') as f:
            f.write('\n'.join(i.nodeid for i in items))
