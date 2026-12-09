import type { CompanyRecruitmentProfileSeed } from "../types";
import {
  JNJ_AUDITED_FOREIGN_DESCRIPTOR_ALIASES,
  JNJ_AUDITED_MAINLAND_DESCRIPTOR_ALIASES,
  WORKDAY_JSON_CONFIG
} from "../shared";

export const profile_johnson_innovative_medicine = {
  companyId: "company-johnson-innovative-medicine",
  sources: [
    {
      sourceId: "source-johnson-innovative-medicine-social",
      executionConfig: {
        adapterId: "official-json",
        json: WORKDAY_JSON_CONFIG,
        transientRetryPolicy: { maxRetries: 1, backoffMs: 10_000 },
        workday: {
          tenant: "jj",
          site: "JJ",
          searchText: "China",
          locationFacetPolicy: {
            kind: "JNJ_AUDITED_LOCATIONS_OVERLAP",
            facetParameter: "locations",
            mainlandDescriptorAliases: JNJ_AUDITED_MAINLAND_DESCRIPTOR_ALIASES,
            foreignDescriptorAliases: JNJ_AUDITED_FOREIGN_DESCRIPTOR_ALIASES
          },
          opaqueMultiLocationDetailPolicy: "JNJ_AUDITED_CHINA_DETAIL_V1",
          pageSize: 20,
          maxPages: 20
        }
      }
    }
  ]
} satisfies CompanyRecruitmentProfileSeed;
