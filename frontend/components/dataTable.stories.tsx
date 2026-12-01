import { Input, VStack } from "@chakra-ui/react";
import type { Meta, StoryObj } from "@storybook/nextjs";
import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import { expect } from "storybook/test";
import DataTable from "./dataTable";
import { Button } from "./ui/button";

interface Recording {
  id: string;
  name: string;
}

const recordings = (count: number): Recording[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `recording-${index + 1}`,
    name: `Recording ${index + 1}`,
  }));

/** Paginates past 10 rows, as My Transcriptions does. */
const RemovableRecordings = ({ count }: { count: number }) => {
  const [data, setData] = useState(() => recordings(count));
  const [filter, setFilter] = useState("");
  const columns: ColumnDef<Recording>[] = [
    { header: "Name", accessorKey: "name" },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      cell: ({ row }) => (
        <Button
          size={"sm"}
          variant={"outline"}
          onClick={() =>
            setData((current) =>
              current.filter(({ id }) => id !== row.original.id),
            )
          }
        >
          Remove {row.original.name}
        </Button>
      ),
    },
  ];
  return (
    <VStack align={"stretch"} gap={4}>
      <Input
        aria-label={"Search recordings"}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <DataTable
        data={data}
        columns={columns}
        globalFilter={filter}
        paginate={data.length > 10}
        getRowId={({ id }: Recording) => id}
      />
    </VStack>
  );
};

const meta = {
  title: "Components/DataTable",
  component: RemovableRecordings,
} satisfies Meta<typeof RemovableRecordings>;

export default meta;

type Story = StoryObj<typeof meta>;

export const RemovingTheOnlyRowOnTheLastPage: Story = {
  args: { count: 21 },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Last Page" }));
    await expect(canvas.getByText("Page 3 of 3")).toBeInTheDocument();

    await userEvent.click(
      canvas.getByRole("button", { name: "Remove Recording 21" }),
    );

    await expect(canvas.getByText("Page 2 of 2")).toBeInTheDocument();
    await expect(
      canvas.getByRole("button", { name: "Remove Recording 20" }),
    ).toBeInTheDocument();
  },
};

export const RemovingRowsUntilPaginationIsOff: Story = {
  args: { count: 11 },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Next Page" }));

    await userEvent.click(
      canvas.getByRole("button", { name: "Remove Recording 11" }),
    );

    await expect(canvas.queryByText(/^Page \d+ of/)).not.toBeInTheDocument();
    await expect(
      canvas.getAllByRole("button", { name: /^Remove Recording/ }),
    ).toHaveLength(10);
  },
};

export const FilteringPastTheCurrentPage: Story = {
  args: { count: 30 },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Last Page" }));

    await userEvent.type(
      canvas.getByRole("textbox", { name: "Search recordings" }),
      "Recording 1",
    );

    await expect(canvas.getByText("Page 2 of 2")).toBeInTheDocument();
    await expect(
      canvas.getByRole("button", { name: "Remove Recording 19" }),
    ).toBeInTheDocument();
  },
};
