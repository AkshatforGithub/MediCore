from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import yaml

_DIR = Path(__file__).parent


@dataclass(frozen=True)
class Prompt:
    id: str
    version: str
    system: str
    user: str
    max_output_tokens: int

    def render(self, **values: str) -> str:
        return self.user.format(**values)


@lru_cache
def load(version: str) -> Prompt:
    """Loads prompts/<version>.yaml, e.g. load("summary.v1")."""
    data = yaml.safe_load((_DIR / f"{version}.yaml").read_text())
    if data["version"] != version:
        raise ValueError(f"prompt file {version} declares version {data['version']}")
    return Prompt(id=data["id"], version=data["version"], system=data["system"], user=data["user"],
                  max_output_tokens=int(data.get("max_output_tokens", 400)))
