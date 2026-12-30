export type VehiclePhoto = {
  url: string;
  credit: string;
  license: string;
  sourceUrl: string;
  licenseUrl: string;
};

/**
 * Reusable Tesla vehicle photos. The images are Wikimedia Commons photographs,
 * not Tesla press assets. Keep the photographer and licence attribution available
 * wherever a default photo is displayed.
 */
const PHOTOS: Array<{ model: string; photo: VehiclePhoto }> = [
  {
    model: "model 3",
    photo: {
      url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c4/Tesla_Model_3_%282023%29_IAA_2023_1X7A0711.jpg/960px-Tesla_Model_3_%282023%29_IAA_2023_1X7A0711.jpg",
      credit: "Alexander-93 / Wikimedia Commons",
      license: "CC BY-SA 4.0",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:Tesla_Model_3_(2023)_IAA_2023_1X7A0711.jpg",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    },
  },
  {
    model: "model s",
    photo: {
      url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b6/2021_Tesla_Model_S_P2_Long_Range_front_right_view.jpg/960px-2021_Tesla_Model_S_P2_Long_Range_front_right_view.jpg",
      credit: "Dllu / Wikimedia Commons",
      license: "CC BY-SA 4.0",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:2021_Tesla_Model_S_P2_Long_Range_front_right_view.jpg",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    },
  },
  {
    model: "model x",
    photo: {
      url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/8a/Tesla_Model_X_Plaid_Front.jpg/960px-Tesla_Model_X_Plaid_Front.jpg",
      credit: "Mpelas199 / Wikimedia Commons",
      license: "CC0 1.0",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Tesla_Model_X_Plaid_Front.jpg",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    },
  },
  {
    model: "model y",
    photo: {
      url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/0/0c/Tesla_Model_Y_%282025%29_DSC_8297.jpg/960px-Tesla_Model_Y_%282025%29_DSC_8297.jpg",
      credit: "Alexander Migl / Wikimedia Commons",
      license: "CC BY-SA 4.0",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Tesla_Model_Y_(2025)_DSC_8297.jpg",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    },
  },
];

export function getDefaultVehiclePhoto(modelName: string | null | undefined): VehiclePhoto | null {
  const normalized = String(modelName ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  const match = PHOTOS.find(({ model }) => normalized === model || normalized.includes(model));
  return match?.photo ?? null;
}
