#!/usr/bin/env bash
set -euo pipefail
: "${PAPER_VERSION:=1.21.4}"
: "${PAPER_BUILD:=232}"
curl --fail --location --output paper.jar "https://api.papermc.io/v2/projects/paper/versions/${PAPER_VERSION}/builds/${PAPER_BUILD}/downloads/paper-${PAPER_VERSION}-${PAPER_BUILD}.jar"
printf 'eula=true\n' > eula.txt
