repo-map treats `.envrc` as a credential-bearing basename: structural maps omit it and direct `packFiles` calls skip it before reading, while safe `.env` examples remain unchanged.
