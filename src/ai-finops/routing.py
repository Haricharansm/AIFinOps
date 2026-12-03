"""Resolve named model routes from an operator-managed endpoint catalog."""

import os
from dataclasses import dataclass
from urllib.parse import urlsplit

from gateway import Gateway


@dataclass(frozen=True)
class Model:
    name: str
    allowance: int
    gateway: Gateway | None = None


@dataclass(frozen=True)
class Router:
    alias: str
    small: Model
    large: Model
    threshold: int
    groups: frozenset[str]

    def select(self, prompt, groups):
        if self.groups and not self.groups.intersection(groups):
            raise PermissionError("Your session is outside this router's access groups.")
        size = len(prompt.encode("utf-8"))
        tier = "standard" if size <= self.threshold else "extended"
        model = self.small if tier == "standard" else self.large
        return model, {"alias": self.alias, "tier": tier, "model": model.name,
                       "allowance_micros": model.allowance, "prompt_bytes": size}

    def describe(self):
        return {"alias": self.alias, "standard": self.small.name,
                "extended": self.large.name, "threshold": self.threshold}


def positive_integer(value, maximum=2**63 - 1):
    if type(value) is not int or not 0 < value <= maximum:
        raise ValueError(f"expected an integer between 1 and {maximum}")
    return value


def load_routers(config, database=None, monthly_limit=None):
    models = {}
    for name, settings in config["models"].items():
        allowance = positive_integer(settings["allowance_micros"])
        gateway = None
        if database is not None:
            endpoint = settings["endpoint"]
            url = urlsplit(endpoint)
            if url.scheme != "https" or not url.hostname or url.username or url.password or url.fragment:
                raise ValueError(f"{name}: endpoint must be HTTPS without credentials or fragments")
            key = os.environ.get(settings["key_env"])
            if not key:
                raise ValueError(f"{name}: credential environment variable is missing")
            gateway = Gateway(endpoint, key, database, monthly_limit, allowance,
                              positive_integer(settings.get("output_tokens", 256)))
        models[name] = Model(name, allowance, gateway)

    routers = {}
    for alias, rule in config["routers"].items():
        groups = rule.get("groups", [])
        if not isinstance(groups, list) or any(not isinstance(group, str) or not group for group in groups):
            raise ValueError(f"{alias}: groups must be a list of nonempty strings")
        routers[alias] = Router(alias, models[rule["standard"]], models[rule["extended"]],
                                positive_integer(rule["threshold_bytes"], 8192), frozenset(groups))
    if not routers:
        raise ValueError("configure at least one router")
    return routers
